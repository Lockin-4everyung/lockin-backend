import { HttpStatus, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { User } from '@prisma/client';
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { domainError, ErrorCode } from '../common/error-codes';
import { MailService } from '../mail/mail.service';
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

@Injectable()
export class AuthService {
  private readonly accessSecret: string;
  private readonly accessTtlSeconds: number;
  private readonly refreshTtlSeconds: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly mailService: MailService,
  ) {
    this.accessSecret = process.env.JWT_ACCESS_SECRET || 'lockin-local-dev-access-secret-key-2026';
    this.accessTtlSeconds = Number(process.env.JWT_ACCESS_TTL_SECONDS ?? 900);
    this.refreshTtlSeconds = Number(process.env.JWT_REFRESH_TTL_SECONDS ?? 2592000);
  }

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

    await this.prisma.otpChallenge.create({
      data: {
        email,
        codeHash: hashOtpCode(email, code),
        expiresAt,
      },
    });

    await this.mailService.send({
      to: email,
      subject: 'LockIn verification code',
      text: `Your LockIn verification code is ${code}. It expires in 10 minutes.`,
    });

    return {
      message: 'If the email is valid, a verification code has been sent.',
      expiresInSeconds: OTP_TTL_MS / 1000,
    };
  }

  async verifyOtp(rawEmail: string, code: string, displayName?: string): Promise<AuthTokensDto> {
    const email = rawEmail.trim().toLowerCase();
    const now = new Date();

    const result = await this.prisma.$transaction(async (tx) => {
      const challenge = await tx.otpChallenge.findFirst({
        where: {
          email,
          consumedAt: null,
        },
        orderBy: { createdAt: 'desc' },
      });

      if (!challenge || challenge.expiresAt.getTime() <= now.getTime()) {
        throw domainError(HttpStatus.UNAUTHORIZED, ErrorCode.InvalidOtp, 'Invalid or expired verification code');
      }
      if (challenge.attempts >= OTP_MAX_ATTEMPTS) {
        throw domainError(HttpStatus.UNAUTHORIZED, ErrorCode.InvalidOtp, 'Verification code has exceeded maximum attempts');
      }

      const expected = Buffer.from(challenge.codeHash, 'hex');
      const actual = Buffer.from(hashOtpCode(email, code), 'hex');
      const matches = expected.length === actual.length && timingSafeEqual(expected, actual);

      if (!matches) {
        await tx.otpChallenge.update({
          where: { id: challenge.id },
          data: { attempts: { increment: 1 } },
        });
        throw domainError(HttpStatus.UNAUTHORIZED, ErrorCode.InvalidOtp, 'Invalid or expired verification code');
      }

      await tx.otpChallenge.update({
        where: { id: challenge.id },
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
          tokenHash: sha256(rawRefreshToken),
          expiresAt: new Date(now.getTime() + this.refreshTtlSeconds * 1000),
        },
      });

      return { user, rawRefreshToken };
    });

    const accessToken = await this.signAccessToken(result.user);
    return {
      accessToken,
      refreshToken: result.rawRefreshToken,
      expiresInSeconds: this.accessTtlSeconds,
      user: toUserProfileDto(result.user),
    };
  }

  async refresh(rawRefreshToken: string): Promise<AuthTokensDto> {
    const tokenHash = sha256(rawRefreshToken);
    const now = new Date();

    const rotated = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.refreshToken.findUnique({
        where: { tokenHash },
        include: { user: true },
      });

      if (!existing || existing.revokedAt !== null || existing.expiresAt.getTime() <= now.getTime()) {
        throw domainError(HttpStatus.UNAUTHORIZED, ErrorCode.AuthRequired, 'Invalid or expired refresh token');
      }

      await tx.refreshToken.update({
        where: { id: existing.id },
        data: { revokedAt: now },
      });

      const nextRawToken = randomBytes(32).toString('hex');
      await tx.refreshToken.create({
        data: {
          userId: existing.userId,
          tokenHash: sha256(nextRawToken),
          expiresAt: new Date(now.getTime() + this.refreshTtlSeconds * 1000),
        },
      });

      return { user: existing.user, nextRawToken };
    });

    const accessToken = await this.signAccessToken(rotated.user);
    return {
      accessToken,
      refreshToken: rotated.nextRawToken,
      expiresInSeconds: this.accessTtlSeconds,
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
    const user = await this.prisma.user.update({
      where: { id: userId },
      data: { displayName },
    });
    return toUserProfileDto(user);
  }

  private signAccessToken(user: User): Promise<string> {
    return this.jwtService.signAsync(
      { sub: user.id, email: user.email, type: 'access' },
      { secret: this.accessSecret, expiresIn: this.accessTtlSeconds },
    );
  }
}
