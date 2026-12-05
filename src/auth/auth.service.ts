import { HttpStatus, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { User } from '@prisma/client';
import { createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { domainError, ErrorCode } from '../common/error-codes';
import { TokenCryptoService } from '../common/token-crypto.service';
import { AppConfigService } from '../config/app-config.service';
import { MailOutboxService } from '../mail/mail-outbox.service';
import { MailTemplateService } from '../mail/mail-template.service';
import { PrismaService } from '../prisma/prisma.service';
import { toUserProfileDto } from '../users/users.service';
import { AuthTokensDto, LogoutResponseDto, OtpRequestedDto } from './dto/auth.dto';

const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const OTP_WINDOW_MS = 15 * 60 * 1000;
const OTP_MAX_REQUESTS_PER_WINDOW = 5;

type VerifyOtpTxResult =
  | { ok: true; user: User; rawRefreshToken: string }
  | { ok: false; reason: 'invalid' | 'max_attempts' };

type RefreshTxResult = { ok: true; user: User; nextRawToken: string } | { ok: false };

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly mailOutbox: MailOutboxService,
    private readonly mailTemplates: MailTemplateService,
    private readonly tokenCrypto: TokenCryptoService,
    private readonly config: AppConfigService,
  ) {}

  private hashOtpCode(email: string, code: string): string {
    return createHmac('sha256', this.config.jwtAccessSecret)
      .update(`${email.toLowerCase()}:${code}`)
      .digest('hex');
  }

  async requestOtp(rawEmail: string): Promise<OtpRequestedDto> {
    const email = rawEmail.trim().toLowerCase();
    const code = String(randomInt(100000, 1000000));

    const outboxId = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(hashtextextended(${`otp:${email}`}, 0))) AS otp_lock`;
      const now = new Date();
      const windowStart = new Date(now.getTime() - OTP_WINDOW_MS);

      const recentCount = await tx.otpChallenge.count({
        where: {
          email,
          createdAt: { gte: windowStart },
        },
      });
      if (recentCount >= OTP_MAX_REQUESTS_PER_WINDOW) {
        throw domainError(
          HttpStatus.TOO_MANY_REQUESTS,
          ErrorCode.OtpRateLimited,
          'Too many verification code requests. Please try again later.',
        );
      }

      const expiresAt = new Date(now.getTime() + OTP_TTL_MS);
      await tx.otpChallenge.create({
        data: {
          email,
          codeHash: this.hashOtpCode(email, code),
          expiresAt,
        },
      });

      return this.mailOutbox.enqueue(tx, this.mailTemplates.otpVerification(email, code));
    });

    await this.mailOutbox.dispatchAfterCommit([outboxId]);

    return {
      message: 'If the email is valid, a verification code has been sent.',
      expiresInSeconds: OTP_TTL_MS / 1000,
    };
  }

  async verifyOtp(rawEmail: string, code: string, displayName?: string): Promise<AuthTokensDto> {
    const email = rawEmail.trim().toLowerCase();

    const result = await this.prisma.$transaction(async (tx): Promise<VerifyOtpTxResult> => {
      await tx.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(hashtextextended(${`otp:${email}`}, 0))) AS otp_lock`;
      const now = new Date();

      const challenge = await tx.otpChallenge.findFirst({
        where: {
          email,
          consumedAt: null,
        },
        orderBy: { createdAt: 'desc' },
      });

      if (!challenge || challenge.expiresAt.getTime() <= now.getTime()) {
        return { ok: false, reason: 'invalid' };
      }
      if (challenge.attempts >= OTP_MAX_ATTEMPTS) {
        return { ok: false, reason: 'max_attempts' };
      }

      const expected = Buffer.from(challenge.codeHash, 'hex');
      const actual = Buffer.from(this.hashOtpCode(email, code), 'hex');
      const matches = expected.length === actual.length && timingSafeEqual(expected, actual);

      if (!matches) {
        await tx.otpChallenge.update({
          where: { id: challenge.id },
          data: { attempts: { increment: 1 } },
        });
        return { ok: false, reason: 'invalid' };
      }

      await tx.otpChallenge.updateMany({
        where: { email, consumedAt: null },
        data: { consumedAt: now },
      });

      const user = await tx.user.upsert({
        where: { email },
        create: {
          email,
          displayName: displayName ?? null,
        },
        update: displayName !== undefined ? { displayName } : {},
      });

      const rawRefreshToken = randomBytes(32).toString('hex');
      await tx.refreshToken.create({
        data: {
          userId: user.id,
          familyId: randomUUID(),
          tokenHash: this.tokenCrypto.sha256Hex(rawRefreshToken),
          expiresAt: new Date(now.getTime() + this.config.jwtRefreshTtlSeconds * 1000),
        },
      });

      return { ok: true, user, rawRefreshToken };
    });

    if (!result.ok) {
      const message =
        result.reason === 'max_attempts'
          ? 'Verification code has exceeded maximum attempts'
          : 'Invalid or expired verification code';
      throw domainError(HttpStatus.UNAUTHORIZED, ErrorCode.InvalidOtp, message);
    }

    const accessToken = await this.signAccessToken(result.user);
    return {
      accessToken,
      refreshToken: result.rawRefreshToken,
      expiresInSeconds: this.config.jwtAccessTtlSeconds,
      user: toUserProfileDto(result.user),
    };
  }

  async refresh(rawRefreshToken: string): Promise<AuthTokensDto> {
    const tokenHash = this.tokenCrypto.sha256Hex(rawRefreshToken);

    const rotated = await this.prisma.$transaction(async (tx): Promise<RefreshTxResult> => {
      await tx.$queryRaw`SELECT id FROM refresh_tokens WHERE token_hash = ${tokenHash} FOR UPDATE`;
      const now = new Date();

      const existing = await tx.refreshToken.findUnique({
        where: { tokenHash },
        include: { user: true },
      });

      if (!existing) {
        return { ok: false };
      }

      if (existing.revokedAt !== null) {
        if (existing.replacedByTokenId !== null) {
          await tx.refreshToken.updateMany({
            where: { familyId: existing.familyId, revokedAt: null },
            data: { revokedAt: now },
          });
        }
        return { ok: false };
      }

      if (existing.expiresAt.getTime() <= now.getTime()) {
        return { ok: false };
      }

      const nextRawToken = randomBytes(32).toString('hex');
      const nextToken = await tx.refreshToken.create({
        data: {
          userId: existing.userId,
          familyId: existing.familyId,
          tokenHash: this.tokenCrypto.sha256Hex(nextRawToken),
          expiresAt: new Date(now.getTime() + this.config.jwtRefreshTtlSeconds * 1000),
        },
      });

      await tx.refreshToken.update({
        where: { id: existing.id },
        data: {
          revokedAt: now,
          replacedByTokenId: nextToken.id,
        },
      });

      return { ok: true, user: existing.user, nextRawToken };
    });

    if (!rotated.ok) {
      throw domainError(
        HttpStatus.UNAUTHORIZED,
        ErrorCode.AuthRequired,
        'Invalid or expired refresh token',
      );
    }

    const accessToken = await this.signAccessToken(rotated.user);
    return {
      accessToken,
      refreshToken: rotated.nextRawToken,
      expiresInSeconds: this.config.jwtAccessTtlSeconds,
      user: toUserProfileDto(rotated.user),
    };
  }

  async logout(userId: string, rawRefreshToken: string): Promise<LogoutResponseDto> {
    const tokenHash = this.tokenCrypto.sha256Hex(rawRefreshToken);
    await this.prisma.refreshToken.updateMany({
      where: {
        userId,
        tokenHash,
        revokedAt: null,
      },
      data: { revokedAt: new Date() },
    });
    return { loggedOut: true };
  }

  private signAccessToken(user: User): Promise<string> {
    return this.jwtService.signAsync(
      { sub: user.id, email: user.email, type: 'access' },
      { secret: this.config.jwtAccessSecret, expiresIn: this.config.jwtAccessTtlSeconds },
    );
  }
}
