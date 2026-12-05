import { ExecutionContext, HttpStatus } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { AuthGuard } from '../../src/auth/auth.guard';
import { AuthService } from '../../src/auth/auth.service';
import { AppConfigService } from '../../src/config/app-config.service';
import { HealthController } from '../../src/health/health.controller';
import { HealthService } from '../../src/health/health.service';
import { MailOutboxService } from '../../src/mail/mail-outbox.service';
import { MailTemplateService } from '../../src/mail/mail-template.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { UsersService } from '../../src/users/users.service';

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

describe('AuthService', () => {
  const config = {
    jwtAccessSecret: 'test-access-secret-key-at-least-32-chars',
    jwtAccessTtlSeconds: 900,
    jwtRefreshTtlSeconds: 3600,
  } as AppConfigService;

  function makeService(prismaOverrides: Record<string, unknown> = {}) {
    const jwtService = { signAsync: jest.fn().mockResolvedValue('signed-jwt') } as unknown as JwtService;
    const mailOutbox = {
      enqueue: jest.fn().mockResolvedValue('outbox-1'),
      dispatchAfterCommit: jest.fn().mockResolvedValue(undefined),
    } as unknown as MailOutboxService;
    const mailTemplates = new MailTemplateService();
    const prisma = {
      otpChallenge: { count: jest.fn().mockResolvedValue(0) },
      refreshToken: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      $transaction: jest.fn(),
      ...prismaOverrides,
    } as unknown as PrismaService;
    const service = new AuthService(prisma, jwtService, mailOutbox, mailTemplates, config);
    return { service, prisma, jwtService, mailOutbox };
  }

  it('requests OTP, enqueues mail, and enforces per-email rate limit', async () => {
    const tx = { otpChallenge: { create: jest.fn().mockResolvedValue({ id: 'otp-1' }) } };
    const { service, prisma, mailOutbox } = makeService({
      $transaction: jest.fn(async (cb) => cb(tx)),
    });

    const res = await service.requestOtp('  Student@HCMUT.edu.vn ');
    expect(res.expiresInSeconds).toBe(600);
    expect(tx.otpChallenge.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ email: 'student@hcmut.edu.vn' }) }),
    );
    expect(mailOutbox.enqueue).toHaveBeenCalledTimes(1);
    expect(mailOutbox.dispatchAfterCommit).toHaveBeenCalledWith(['outbox-1']);

    (prisma.otpChallenge.count as jest.Mock).mockResolvedValueOnce(5);
    await expect(service.requestOtp('student@hcmut.edu.vn')).rejects.toMatchObject({
      status: HttpStatus.TOO_MANY_REQUESTS,
    });
  });

  it('verifies OTP across invalid, expired, max attempts, wrong code, and success paths', async () => {
    const now = new Date();
    const future = new Date(now.getTime() + 60_000);
    const past = new Date(now.getTime() - 60_000);
    const email = 'alice@hcmut.edu.vn';
    const user = { id: 'u1', email, displayName: 'Alice', createdAt: now, updatedAt: now };

    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ locked: 1 }]),
      otpChallenge: {
        findFirst: jest.fn(),
        update: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      user: { upsert: jest.fn().mockResolvedValue(user) },
      refreshToken: { create: jest.fn().mockResolvedValue({ id: 'rt-1' }) },
    };
    const { service } = makeService({ $transaction: jest.fn(async (cb) => cb(tx)) });

    // Expired
    tx.otpChallenge.findFirst.mockResolvedValueOnce({
      id: 'c1',
      codeHash: sha256(`${email}:123456`),
      expiresAt: past,
      attempts: 0,
    });
    await expect(service.verifyOtp(email, '123456')).rejects.toMatchObject({ status: 401 });

    // Max attempts
    tx.otpChallenge.findFirst.mockResolvedValueOnce({
      id: 'c2',
      codeHash: sha256(`${email}:123456`),
      expiresAt: future,
      attempts: 5,
    });
    await expect(service.verifyOtp(email, '123456')).rejects.toMatchObject({ status: 401 });

    // Wrong code increments attempts
    tx.otpChallenge.findFirst.mockResolvedValueOnce({
      id: 'c3',
      codeHash: sha256(`${email}:123456`),
      expiresAt: future,
      attempts: 1,
    });
    await expect(service.verifyOtp(email, '000000')).rejects.toMatchObject({ status: 401 });
    expect(tx.otpChallenge.update).toHaveBeenCalledWith({
      where: { id: 'c3' },
      data: { attempts: { increment: 1 } },
    });

    // Valid code issues access & refresh tokens
    tx.otpChallenge.findFirst.mockResolvedValueOnce({
      id: 'c4',
      codeHash: sha256(`${email}:654321`),
      expiresAt: future,
      attempts: 0,
    });
    const tokens = await service.verifyOtp(email, '654321', 'Alice');
    expect(tokens.accessToken).toBe('signed-jwt');
    expect(tokens.refreshToken).toHaveLength(64);
    expect(tokens.user.email).toBe(email);
  });

  it('rotates refresh token, detects family reuse, and logs out', async () => {
    const now = new Date();
    const future = new Date(now.getTime() + 60_000);
    const past = new Date(now.getTime() - 60_000);
    const user = { id: 'u1', email: 'a@b.com', displayName: 'A', createdAt: now, updatedAt: now };

    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      refreshToken: {
        findUnique: jest.fn(),
        create: jest.fn().mockResolvedValue({ id: 'rt-new' }),
        update: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: 2 }),
      },
    };
    const { service, prisma } = makeService({ $transaction: jest.fn(async (cb) => cb(tx)) });

    // Missing token
    tx.refreshToken.findUnique.mockResolvedValueOnce(null);
    await expect(service.refresh('unknown')).rejects.toMatchObject({ status: 401 });

    // Reused rotated token revokes entire family
    tx.refreshToken.findUnique.mockResolvedValueOnce({
      id: 'rt-old',
      userId: 'u1',
      familyId: 'fam-1',
      revokedAt: past,
      replacedByTokenId: 'rt-next',
      expiresAt: future,
      user,
    });
    await expect(service.refresh('reused-token')).rejects.toMatchObject({ status: 401 });
    expect(tx.refreshToken.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { familyId: 'fam-1', revokedAt: null } }),
    );

    // Expired token
    tx.refreshToken.findUnique.mockResolvedValueOnce({
      id: 'rt-exp',
      userId: 'u1',
      familyId: 'fam-2',
      revokedAt: null,
      replacedByTokenId: null,
      expiresAt: past,
      user,
    });
    await expect(service.refresh('expired-token')).rejects.toMatchObject({ status: 401 });

    // Valid rotation
    tx.refreshToken.findUnique.mockResolvedValueOnce({
      id: 'rt-1',
      userId: 'u1',
      familyId: 'fam-3',
      revokedAt: null,
      replacedByTokenId: null,
      expiresAt: future,
      user,
    });
    const rotated = await service.refresh('valid-token');
    expect(rotated.accessToken).toBe('signed-jwt');
    expect(rotated.refreshToken).toHaveLength(64);
    expect(tx.refreshToken.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'rt-1' }, data: expect.objectContaining({ replacedByTokenId: 'rt-new' }) }),
    );

    const logoutRes = await service.logout('u1', 'valid-token');
    expect(logoutRes).toEqual({ loggedOut: true });
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledTimes(1);
  });
});

describe('AuthGuard', () => {
  const config = { jwtAccessSecret: 'secret-key' } as AppConfigService;

  function makeContext(headers: Record<string, string | string[] | undefined>) {
    const request: { headers: Record<string, string | string[] | undefined>; user?: unknown } = { headers };
    const ctx = {
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext;
    return { ctx, request };
  }

  it('allows public routes and authenticates valid Bearer tokens', async () => {
    const jwt = { verifyAsync: jest.fn() } as unknown as JwtService;
    const reflector = { getAllAndOverride: jest.fn() } as unknown as Reflector;
    const guard = new AuthGuard(jwt, config, reflector);

    (reflector.getAllAndOverride as jest.Mock).mockReturnValueOnce(true);
    expect(await guard.canActivate(makeContext({}).ctx)).toBe(true);

    (reflector.getAllAndOverride as jest.Mock).mockReturnValue(false);
    await expect(guard.canActivate(makeContext({}).ctx)).rejects.toMatchObject({ status: 401 });
    await expect(guard.canActivate(makeContext({ authorization: 'Bearer   ' }).ctx)).rejects.toMatchObject({
      status: 401,
    });

    (jwt.verifyAsync as jest.Mock).mockResolvedValueOnce({ sub: 'u1', email: 'a@b.com', type: 'refresh' });
    await expect(guard.canActivate(makeContext({ authorization: 'Bearer bad' }).ctx)).rejects.toMatchObject({
      status: 401,
    });

    (jwt.verifyAsync as jest.Mock).mockResolvedValueOnce({ sub: 'u1', email: 'a@b.com', type: 'access' });
    const valid = makeContext({ authorization: 'Bearer good-token' });
    expect(await guard.canActivate(valid.ctx)).toBe(true);
    expect(valid.request.user).toEqual({ userId: 'u1', email: 'a@b.com' });
  });
});

describe('UsersService & HealthController', () => {
  it('gets and updates user profile and maps P2025 to 401', async () => {
    const now = new Date();
    const user = { id: 'u1', email: 'a@b.com', displayName: 'Minh', createdAt: now, updatedAt: now };
    const prisma = {
      user: {
        findUnique: jest.fn().mockResolvedValueOnce(user).mockResolvedValueOnce(null),
        update: jest
          .fn()
          .mockResolvedValueOnce({ ...user, displayName: 'New Name' })
          .mockRejectedValueOnce(
            new Prisma.PrismaClientKnownRequestError('not found', { code: 'P2025', clientVersion: '6.19.3' }),
          ),
      },
    } as unknown as PrismaService;

    const svc = new UsersService(prisma);
    expect((await svc.getProfile('u1')).displayName).toBe('Minh');
    await expect(svc.getProfile('missing')).rejects.toMatchObject({ status: 401 });

    expect((await svc.updateDisplayName('u1', 'New Name')).displayName).toBe('New Name');
    await expect(svc.updateDisplayName('missing', 'X')).rejects.toMatchObject({ status: 401 });
  });

  it('reports liveness, readiness, DB outage 503, and shutdown 503 in HealthService/Controller', async () => {
    const prisma = {
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([{ '?column?': 1 }])
        .mockRejectedValueOnce(new Error('connection refused')),
    } as unknown as PrismaService;
    const healthService = new HealthService(prisma);
    const ctrl = new HealthController(healthService);

    expect(ctrl.liveness().status).toBe('ok');
    expect((await ctrl.check()).db).toBe('up');
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);

    await expect(ctrl.readiness()).rejects.toMatchObject({ status: HttpStatus.SERVICE_UNAVAILABLE });

    healthService.beforeApplicationShutdown();
    await expect(ctrl.readiness()).rejects.toMatchObject({ status: HttpStatus.SERVICE_UNAVAILABLE });
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(2);
  });
});
