import { HttpStatus, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Prisma, User } from '@prisma/client';
import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { domainError, ErrorCode } from '../common/error-codes';
import { AppConfigService } from '../config/app-config.service';
import { MailOutboxService } from '../mail/mail-outbox.service';
import { PrismaService } from '../prisma/prisma.service';
import { AuthTokensDto, OtpRequestedDto, UserProfileDto } from './dto/auth.dto';

const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const OTP_WINDOW_MS = 15 * 60 * 1000;
const OTP_MAX_REQUESTS_PER_WINDOW = 5;

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function hashOtpCode(email: string, code: string): string {
  return sha256(`${email.toLowerCase()}:${code}`);
}

function toUserProfileDto(user: User): UserProfileDto {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    createdAt: user.createdAt.toISOString(),
  };
}

type VerifyOtpTxResult =
  | { ok: true; user: User; rawRefreshToken: string }
  | { ok: false; reason: 'invalid' | 'max_attempts' };

type RefreshTxResult =
  | { ok: true; user: User; nextRawToken: string }
  | { ok: false };

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly mailOutbox: MailOutboxService,
    private readonly config: AppConfigService,
  ) {}

  async requestOtp(rawEmail: string): Promise<OtpRequestedDto> {
    const email = rawEmail.trim().toLowerCase();
    const now = new Date();
    const windowStart = new Date(now.getTime() - OTP_WINDOW_MS);

    const recentCount = await this.prisma.otpChallenge.count({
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

    const code = String(randomInt(100000, 1000000));
    const expiresAt = new Date(now.getTime() + OTP_TTL_MS);

    await this.prisma.$transaction(async (tx) => {
      await tx.otpChallenge.create({
        data: {
          email,
          codeHash: hashOtpCode(email, code),
          expiresAt,
        },
      });

      await this.mailOutbox.enqueue(tx, {
        to: email,
        subject: 'LockIn verification code',
        text: `Your LockIn verification code is ${code}. It expires in 10 minutes.`,
      });
    });

    await this.mailOutbox.dispatchAfterCommit();

    return {
      message: 'If the email is valid, a verification code has been sent.',
      expiresInSeconds: OTP_TTL_MS / 1000,
    };
  }

  async verifyOtp(rawEmail: string, code: string, displayName?: string): Promise<AuthTokensDto> {
    const email = rawEmail.trim().toLowerCase();

    const result = await this.prisma.$transaction(async (tx): Promise<VerifyOtpTxResult> => {
      // Serialize concurrent verification attempts for the same email.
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
      const actual = Buffer.from(hashOtpCode(email, code), 'hex');
      const matches = expected.length === actual.length && timingSafeEqual(expected, actual);

      if (!matches) {
        // Return instead of throwing so Prisma commits the incremented attempt count.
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
          tokenHash: sha256(rawRefreshToken),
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
    const tokenHash = sha256(rawRefreshToken);

    const rotated = await this.prisma.$transaction(async (tx): Promise<RefreshTxResult> => {
      // Lock the refresh token row to serialize concurrent mobile refresh calls.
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
        // Reuse detection: if an already-rotated token is presented again, revoke its entire family.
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
          tokenHash: sha256(nextRawToken),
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
      throw domainError(HttpStatus.UNAUTHORIZED, ErrorCode.AuthRequired, 'Invalid or expired refresh token');
    }

    const accessToken = await this.signAccessToken(rotated.user);
    return {
      accessToken,
      refreshToken: rotated.nextRawToken,
      expiresInSeconds: this.config.jwtAccessTtlSeconds,
      user: toUserProfileDto(rotated.user),
    };
  }

  async logout(userId: string, rawRefreshToken: string): Promise<{ loggedOut: true }> {
    const tokenHash = sha256(rawRefreshToken);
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

  async getMe(userId: string): Promise<UserProfileDto> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      throw domainError(HttpStatus.UNAUTHORIZED, ErrorCode.AuthRequired, 'Account not found');
    }
    return toUserProfileDto(user);
  }

  async updateMe(userId: string, displayName: string): Promise<UserProfileDto> {
    try {
      const user = await this.prisma.user.update({
        where: { id: userId },
        data: { displayName },
      });
      return toUserProfileDto(user);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
        throw domainError(HttpStatus.UNAUTHORIZED, ErrorCode.AuthRequired, 'Account not found');
      }
      throw error;
    }
  }

  private signAccessToken(user: User): Promise<string> {
    return this.jwtService.signAsync(
      { sub: user.id, email: user.email, type: 'access' },
      { secret: this.config.jwtAccessSecret, expiresIn: this.config.jwtAccessTtlSeconds },
    );
  }
}
