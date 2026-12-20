import {
  ArgumentsHost,
  CallHandler,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ThrottlerException } from '@nestjs/throttler';
import { Prisma } from '@prisma/client';
jest.mock('@sentry/node', () => ({
  init: jest.fn(),
  isInitialized: jest.fn(() => false),
  withScope: jest.fn(),
  captureException: jest.fn(),
}));

import * as Sentry from '@sentry/node';
import { lastValueFrom, of, throwError } from 'rxjs';
import { domainError, ErrorCode, httpReasonPhrase } from '../../src/common/error-codes';
import { AllExceptionsFilter } from '../../src/common/filters/all-exceptions.filter';
import { hashCommandPayload, IdempotencyService } from '../../src/common/idempotency.service';
import { computeWeakEtag, EtagInterceptor } from '../../src/common/interceptors/etag.interceptor';
import { RequestContextInterceptor } from '../../src/common/interceptors/request-context.interceptor';
import { ParseUuidOrNotFoundPipe } from '../../src/common/pipes/parse-uuid-or-not-found.pipe';
import { redactSensitiveUrl } from '../../src/common/redact-url';
import { captureServerException, initSentry } from '../../src/common/sentry';
import {
  classifyCheckInTime,
  computeEffectiveStatus,
  getCheckInOpenAt,
  getOnTimeDeadline,
  isBeforeModifyCutoff,
} from '../../src/common/time';
import { TokenCryptoService } from '../../src/common/token-crypto.service';
import { isValidIanaTimezone } from '../../src/common/validators/is-iana-timezone.validator';
import { validateEnv } from '../../src/config/app-config';
import { AppConfigService } from '../../src/config/app-config.service';

describe('AppConfig & validateEnv', () => {
  const baseEnv = {
    DATABASE_URL: 'postgresql://lockin:lockin_dev@127.0.0.1:5434/lockin',
  };

  it('uses safe development defaults and parses overrides', () => {
    const dev = validateEnv(baseEnv);
    expect(dev.nodeEnv).toBe('development');
    expect(dev.port).toBe(3000);
    expect(dev.corsOrigins).toBe(true);
    expect(dev.enableSwagger).toBe(true);
    expect(dev.throttleLimit).toBe(120);

    const custom = validateEnv({
      ...baseEnv,
      NODE_ENV: 'test',
      PORT: '4100',
      CORS_ORIGINS: 'https://a.example, https://b.example',
      ENABLE_SWAGGER: 'false',
      MAIL_CAPTURE_FILE: '/tmp/mail.jsonl',
    });
    expect(custom.port).toBe(4100);
    expect(custom.corsOrigins).toEqual(['https://a.example', 'https://b.example']);
    expect(custom.enableSwagger).toBe(false);
    expect(custom.throttleLimit).toBe(1000);
    expect(custom.mailCaptureFile).toBe('/tmp/mail.jsonl');
  });

  it('enforces strong secrets and secure defaults in production', () => {
    expect(() => validateEnv({ NODE_ENV: 'production' })).toThrow(/DATABASE_URL is required/);
    expect(() => validateEnv({ ...baseEnv, NODE_ENV: 'production' })).toThrow(
      /JWT_ACCESS_SECRET is required/,
    );
    expect(() =>
      validateEnv({
        ...baseEnv,
        NODE_ENV: 'production',
        JWT_ACCESS_SECRET: 'replace-with-32-char-access-secret',
        INVITE_TOKEN_SECRET: 'x'.repeat(32),
      }),
    ).toThrow(/JWT_ACCESS_SECRET must be a strong secret/);
    expect(() =>
      validateEnv({
        ...baseEnv,
        NODE_ENV: 'production',
        JWT_ACCESS_SECRET: 'a'.repeat(32),
        INVITE_TOKEN_SECRET: 'short',
      }),
    ).toThrow(/INVITE_TOKEN_SECRET must be a strong secret/);

    const prod = validateEnv({
      ...baseEnv,
      NODE_ENV: 'production',
      JWT_ACCESS_SECRET: 'a'.repeat(32),
      INVITE_TOKEN_SECRET: 'b'.repeat(32),
      MAIL_CAPTURE_FILE: '/tmp/ignored-in-prod.jsonl',
      CORS_ORIGINS: '',
    });
    expect(prod.enableSwagger).toBe(false);
    expect(prod.corsOrigins).toEqual([]);
    expect(prod.mailCaptureFile).toBeUndefined();

    expect(() =>
      validateEnv({
        ...baseEnv,
        NODE_ENV: 'production',
        JWT_ACCESS_SECRET: 'a'.repeat(32),
        INVITE_TOKEN_SECRET: 'b'.repeat(32),
        CORS_ORIGINS: '*',
      }),
    ).toThrow(/CORS_ORIGINS cannot be "\*" in production/);

    const devStarCors = validateEnv({
      ...baseEnv,
      NODE_ENV: 'development',
      CORS_ORIGINS: '*',
    });
    expect(devStarCors.corsOrigins).toBe(true);
  });

  it('rejects invalid numeric or enum env values', () => {
    expect(() => validateEnv({ ...baseEnv, NODE_ENV: 'staging' })).toThrow(/NODE_ENV must be one of/);
    expect(() => validateEnv({ ...baseEnv, PORT: '70000' })).toThrow(/PORT must be an integer/);
    expect(() => validateEnv({ ...baseEnv, SMTP_PORT: '-5' })).toThrow(/SMTP_PORT must be a positive/);
    expect(() => validateEnv({ ...baseEnv, SENTRY_TRACES_SAMPLE_RATE: '1.5' })).toThrow(
      /SENTRY_TRACES_SAMPLE_RATE must be a number between 0 and 1/,
    );
    expect(() => validateEnv({ ...baseEnv, MAIL_OUTBOX_POLL_INTERVAL_MS: '0' })).toThrow(
      /MAIL_OUTBOX_POLL_INTERVAL_MS must be a positive/,
    );
    expect(() => validateEnv({ ...baseEnv, MAILJET_API_KEY: 'only-key' })).toThrow(
      /MAILJET_API_KEY and MAILJET_SECRET_KEY must both be set together/,
    );
  });

  it('exposes all typed getters from AppConfigService', () => {
    const parsed = validateEnv({
      ...baseEnv,
      NODE_ENV: 'production',
      JWT_ACCESS_SECRET: 'a'.repeat(32),
      INVITE_TOKEN_SECRET: 'b'.repeat(32),
      MAILJET_API_KEY: 'mj-pub',
      MAILJET_SECRET_KEY: 'mj-sec',
      SMTP_HOST: 'smtp.example.com',
      SMTP_USER: 'user',
      SMTP_PASS: 'pass',
      MAIL_OUTBOX_POLL_INTERVAL_MS: '30000',
      SENTRY_DSN: 'https://public@example.ingest.sentry.io/1',
      SENTRY_TRACES_SAMPLE_RATE: '0.25',
    });
    const service = new AppConfigService(new ConfigService(parsed));
    expect(service.nodeEnv).toBe('production');
    expect(service.isProduction).toBe(true);
    expect(service.isTest).toBe(false);
    expect(service.port).toBe(3000);
    expect(service.jwtAccessSecret).toBe('a'.repeat(32));
    expect(service.jwtAccessTtlSeconds).toBe(900);
    expect(service.jwtRefreshTtlSeconds).toBe(2592000);
    expect(service.inviteTokenSecret).toBe('b'.repeat(32));
    expect(service.inviteLinkBaseUrl).toBe('lockin://invite');
    expect(service.mailFrom).toContain('LockIn');
    expect(service.mailjetApiKey).toBe('mj-pub');
    expect(service.mailjetSecretKey).toBe('mj-sec');
    expect(service.smtpHost).toBe('smtp.example.com');
    expect(service.smtpPort).toBe(587);
    expect(service.smtpUser).toBe('user');
    expect(service.smtpPass).toBe('pass');
    expect(service.mailCaptureFile).toBeUndefined();
    expect(service.corsOrigins).toEqual([]);
    expect(service.enableSwagger).toBe(false);
    expect(service.throttleTtlMs).toBe(60000);
    expect(service.throttleLimit).toBe(120);
    expect(service.mailOutboxPollIntervalMs).toBe(30000);
    expect(service.sentryDsn).toBe('https://public@example.ingest.sentry.io/1');
    expect(service.sentryTracesSampleRate).toBe(0.25);
  });
});

describe('Sentry helper', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (Sentry.isInitialized as jest.Mock).mockReturnValue(false);
  });

  it('skips initialization when DSN is missing or NODE_ENV is test', () => {
    expect(initSentry({ dsn: undefined, environment: 'production', tracesSampleRate: 0.2 })).toBe(
      false,
    );
    expect(
      initSentry({
        dsn: 'https://public@example.ingest.sentry.io/1',
        environment: 'test',
        tracesSampleRate: 0.2,
      }),
    ).toBe(false);
    expect(Sentry.init).not.toHaveBeenCalled();

    expect(
      initSentry({
        dsn: 'https://public@example.ingest.sentry.io/1',
        environment: 'production',
        tracesSampleRate: 0.2,
      }),
    ).toBe(true);
    expect(Sentry.init).toHaveBeenCalledWith({
      dsn: 'https://public@example.ingest.sentry.io/1',
      environment: 'production',
      tracesSampleRate: 0.2,
    });
  });

  it('captures server exceptions with redacted URLs only when initialized', () => {
    const setTag = jest.fn();
    const setExtra = jest.fn();
    (Sentry.withScope as jest.Mock).mockImplementation((cb: (scope: unknown) => unknown) =>
      cb({ setTag, setExtra }),
    );

    captureServerException(new Error('ignored'), { requestId: 'r1' });
    expect(Sentry.captureException).not.toHaveBeenCalled();

    (Sentry.isInitialized as jest.Mock).mockReturnValue(true);
    const boom = new Error('boom');
    captureServerException(boom, {
      requestId: 'r2',
      method: 'POST',
      url: '/api/v1/invitations/by-token/secret-token/respond',
    });
    expect(setTag).toHaveBeenCalledWith('requestId', 'r2');
    expect(setTag).toHaveBeenCalledWith('http.method', 'POST');
    expect(setExtra).toHaveBeenCalledWith('url', '/api/v1/invitations/by-token/[REDACTED]/respond');
    expect(Sentry.captureException).toHaveBeenCalledWith(boom);
  });
});

describe('Common time helpers', () => {
  const startsAt = new Date('2026-12-01T10:00:00.000Z');
  const endsAt = new Date('2026-12-01T11:00:00.000Z');

  it('computes effective status across lifecycle', () => {
    expect(computeEffectiveStatus(startsAt, endsAt, new Date(), new Date('2026-12-01T09:00:00.000Z'))).toBe(
      'cancelled',
    );
    expect(computeEffectiveStatus(startsAt, endsAt, null, new Date('2026-12-01T09:59:59.000Z'))).toBe(
      'scheduled',
    );
    expect(computeEffectiveStatus(startsAt, endsAt, null, new Date('2026-12-01T10:00:00.000Z'))).toBe(
      'active',
    );
    expect(computeEffectiveStatus(startsAt, endsAt, null, new Date('2026-12-01T11:00:00.000Z'))).toBe(
      'ended',
    );
  });

  it('checks modify cutoff and check-in classification boundaries', () => {
    expect(getCheckInOpenAt(startsAt).toISOString()).toBe('2026-12-01T09:55:00.000Z');
    expect(getOnTimeDeadline(startsAt).toISOString()).toBe('2026-12-01T10:05:00.000Z');

    expect(isBeforeModifyCutoff(startsAt, null, new Date('2026-12-01T09:54:59.999Z'))).toBe(true);
    expect(isBeforeModifyCutoff(startsAt, null, new Date('2026-12-01T09:55:00.000Z'))).toBe(false);
    expect(isBeforeModifyCutoff(startsAt, new Date(), new Date('2026-12-01T09:00:00.000Z'))).toBe(false);

    expect(classifyCheckInTime(startsAt, endsAt, new Date('2026-12-01T09:54:59.000Z'))).toBeNull();
    expect(classifyCheckInTime(startsAt, endsAt, new Date('2026-12-01T09:55:00.000Z'))).toBe('on_time');
    expect(classifyCheckInTime(startsAt, endsAt, new Date('2026-12-01T10:05:00.000Z'))).toBe('on_time');
    expect(classifyCheckInTime(startsAt, endsAt, new Date('2026-12-01T10:05:01.000Z'))).toBe('late');
    expect(classifyCheckInTime(startsAt, endsAt, new Date('2026-12-01T11:00:00.000Z'))).toBeNull();
  });
});

describe('TokenCryptoService', () => {
  const cryptoSvc = new TokenCryptoService({
    inviteTokenSecret: 'unit-test-secret-key-at-least-32-chars!!',
    inviteLinkBaseUrl: 'lockin://invite',
  } as AppConfigService);

  it('generates, hashes, encrypts, decrypts, and formats invite URLs', () => {
    const token = cryptoSvc.generateInviteToken();
    expect(token.length).toBeGreaterThan(20);
    expect(cryptoSvc.sha256Hex(token)).toHaveLength(64);
    expect(cryptoSvc.buildInviteUrl(token)).toBe(`lockin://invite/${token}`);

    const encrypted = cryptoSvc.encryptInviteToken(token);
    expect(cryptoSvc.decryptInviteToken(encrypted)).toBe(token);
  });

  it('throws on invalid or tampered ciphertext', () => {
    expect(() => cryptoSvc.decryptInviteToken('malformed')).toThrow(/Malformed encrypted invite token/);
    const encrypted = cryptoSvc.encryptInviteToken('secret-token');
    const [iv, tag, data] = encrypted.split('.');
    const tampered = `${iv}.${tag}.${data.slice(0, -2)}AA`;
    expect(() => cryptoSvc.decryptInviteToken(tampered)).toThrow();
  });
});

describe('IdempotencyService', () => {
  it('hashes equivalent payloads identically regardless of key order', () => {
    const h1 = hashCommandPayload({ b: [1, { y: 2, x: 1 }], a: 'ok', ignored: undefined });
    const h2 = hashCommandPayload({ a: 'ok', b: [1, { x: 1, y: 2 }] });
    const h3 = hashCommandPayload({ a: 'changed', b: [1, { x: 1, y: 2 }] });
    expect(h1).toBe(h2);
    expect(h1).not.toBe(h3);
  });

  it('executes directly when requestId is omitted', async () => {
    const tx = { $queryRaw: jest.fn(), commandReceipt: { findUnique: jest.fn(), create: jest.fn() } };
    const prisma = { $transaction: jest.fn(async (cb) => cb(tx)) };
    const svc = new IdempotencyService(prisma as never);

    const res = await svc.execute({
      actorId: 'u1',
      command: 'test_cmd',
      payload: { a: 1 },
      handler: async () => ({ ok: true }),
    });
    expect(res).toEqual({ statusCode: 200, body: { ok: true }, replayed: false });
    expect(tx.commandReceipt.create).not.toHaveBeenCalled();
  });

  it('stores receipt on first run, replays on match, and rejects payload mismatch', async () => {
    const receipts = new Map<string, Record<string, unknown>>();
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ locked: 1 }]),
      commandReceipt: {
        findUnique: jest.fn(async ({ where }) => receipts.get(`${where.actorId_requestId.actorId}:${where.actorId_requestId.requestId}`) ?? null),
        create: jest.fn(async ({ data }) => {
          receipts.set(`${data.actorId}:${data.requestId}`, data);
          return data;
        }),
      },
    };
    const prisma = { $transaction: jest.fn(async (cb) => cb(tx)) };
    const svc = new IdempotencyService(prisma as never);

    const first = await svc.execute({
      actorId: 'u1',
      requestId: 'req-1',
      command: 'create_commitment',
      payload: { purpose: 'Study' },
      statusCode: 201,
      handler: async () => ({ id: 'c1' }),
    });
    expect(first).toEqual({ statusCode: 201, body: { id: 'c1' }, replayed: false });

    const onReplayCheck = jest.fn().mockResolvedValue(undefined);
    const replay = await svc.execute({
      actorId: 'u1',
      requestId: 'req-1',
      command: 'create_commitment',
      payload: { purpose: 'Study' },
      onReplayCheck,
      handler: jest.fn(),
    });
    expect(replay).toEqual({ statusCode: 201, body: { id: 'c1' }, replayed: true });
    expect(onReplayCheck).toHaveBeenCalledTimes(1);

    await expect(
      svc.execute({
        actorId: 'u1',
        requestId: 'req-1',
        command: 'create_commitment',
        payload: { purpose: 'Different' },
        handler: jest.fn(),
      }),
    ).rejects.toMatchObject({ status: HttpStatus.CONFLICT });
  });
});

describe('AllExceptionsFilter, Interceptors, Pipe & Validator', () => {
  function createHost(req: Record<string, unknown> = {}) {
    const status = jest.fn().mockReturnThis();
    const json = jest.fn();
    const setHeader = jest.fn();
    const response = { status, json, setHeader, statusCode: 200 };
    const request = { method: 'GET', url: '/api/v1/test', originalUrl: '/api/v1/test', headers: {}, ...req };
    const host = {
      switchToHttp: () => ({
        getRequest: () => request,
        getResponse: () => response,
      }),
    } as unknown as ArgumentsHost;
    return { host, request, response, status, json, setHeader };
  }

  it('formats Throttler, HttpException, Prisma, and 500 errors consistently', () => {
    const filter = new AllExceptionsFilter();

    const h1 = createHost({ requestId: 'rid-1' });
    filter.catch(new ThrottlerException(), h1.host);
    expect(h1.status).toHaveBeenCalledWith(429);
    expect(h1.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: ErrorCode.RateLimited, requestId: 'rid-1' }),
    );

    const h2 = createHost({ requestId: 'rid-2' });
    filter.catch(domainError(HttpStatus.CONFLICT, ErrorCode.VersionConflict, 'Stale version'), h2.host);
    expect(h2.status).toHaveBeenCalledWith(409);
    expect(h2.json).toHaveBeenCalledWith(
      expect.objectContaining({
        code: ErrorCode.VersionConflict,
        message: 'Stale version',
        error: 'Conflict',
      }),
    );

    const h3 = createHost();
    filter.catch(new HttpException('Bad input', HttpStatus.BAD_REQUEST), h3.host);
    expect(h3.status).toHaveBeenCalledWith(400);
    expect(h3.json).toHaveBeenCalledWith(
      expect.objectContaining({
        code: ErrorCode.ValidationError,
        message: 'Bad input',
        error: 'Bad Request',
      }),
    );

    const h3b = createHost();
    filter.catch(new ServiceUnavailableException('DB down'), h3b.host);
    expect(h3b.status).toHaveBeenCalledWith(503);
    expect(h3b.json).toHaveBeenCalledWith(
      expect.objectContaining({
        code: ErrorCode.ServiceUnavailable,
        error: 'Service Unavailable',
      }),
    );

    const h4 = createHost();
    filter.catch(
      new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: '6.19.3' }),
      h4.host,
    );
    expect(h4.status).toHaveBeenCalledWith(409);

    const h5 = createHost();
    filter.catch(
      new Prisma.PrismaClientKnownRequestError('missing', { code: 'P2025', clientVersion: '6.19.3' }),
      h5.host,
    );
    expect(h5.status).toHaveBeenCalledWith(404);

    const errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const h6 = createHost({
      requestId: 'rid-6',
      url: '/api/v1/invitations/by-token/super-secret-token/respond',
    });
    filter.catch(new Error('unexpected crash'), h6.host);
    expect(h6.status).toHaveBeenCalledWith(500);
    expect(h6.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: ErrorCode.InternalError, requestId: 'rid-6' }),
    );
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('/api/v1/invitations/by-token/[REDACTED]/respond'),
      expect.any(String),
    );
    expect(errorSpy).not.toHaveBeenCalledWith(
      expect.stringContaining('super-secret-token'),
      expect.anything(),
    );
    errorSpy.mockRestore();
    expect(httpReasonPhrase(999)).toBe('Error');
  });

  it('handles ETag generation and 304 Not Modified in EtagInterceptor', async () => {
    const e1 = computeWeakEtag({ id: '1', version: 1, serverNow: '2026-12-01T10:00:00.000Z' });
    const e2 = computeWeakEtag({ id: '1', version: 1, serverNow: '2026-12-01T10:00:15.000Z' });
    const e3 = computeWeakEtag({ id: '1', version: 2, serverNow: '2026-12-01T10:00:15.000Z' });
    expect(e1).toBe(e2);
    expect(e1).not.toBe(e3);
    expect(e1).toMatch(/^W\/"[A-Za-z0-9_-]+"$/);

    const interceptor = new EtagInterceptor();
    const body = { id: '1', serverNow: '2026-12-01T10:00:00.000Z' };

    const fresh = createHost({ method: 'GET', headers: {} });
    const out1 = await lastValueFrom(
      interceptor.intercept(fresh.host as unknown as ExecutionContext, { handle: () => of(body) } as CallHandler),
    );
    expect(out1).toEqual(body);
    expect(fresh.setHeader).toHaveBeenCalledWith('ETag', computeWeakEtag(body));

    const cached = createHost({ method: 'GET', headers: { 'if-none-match': computeWeakEtag(body) } });
    const out2 = await lastValueFrom(
      interceptor.intercept(cached.host as unknown as ExecutionContext, { handle: () => of(body) } as CallHandler),
    );
    expect(out2).toBeUndefined();
    expect(cached.status).toHaveBeenCalledWith(HttpStatus.NOT_MODIFIED);

    const post = createHost({ method: 'POST', headers: {} });
    const out3 = await lastValueFrom(
      interceptor.intercept(post.host as unknown as ExecutionContext, { handle: () => of(body) } as CallHandler),
    );
    expect(out3).toEqual(body);
    expect(post.setHeader).not.toHaveBeenCalled();
  });

  it('logs HTTP requests and errors via RequestContextInterceptor with token redaction', async () => {
    expect(redactSensitiveUrl('/api/v1/invitations/by-token/abc123/respond')).toBe(
      '/api/v1/invitations/by-token/[REDACTED]/respond',
    );
    expect(redactSensitiveUrl('/api/v1/invitations/by-token/abc123?x=1')).toBe(
      '/api/v1/invitations/by-token/[REDACTED]?x=1',
    );
    expect(redactSensitiveUrl('/invite/abc123')).toBe('/invite/[REDACTED]');
    expect(redactSensitiveUrl('/invite/abc123?utm=mail')).toBe('/invite/[REDACTED]?utm=mail');
    expect(redactSensitiveUrl('/api/v1/me/invitations/abc123/respond')).toBe(
      '/api/v1/me/invitations/abc123/respond',
    );

    const logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    const interceptor = new RequestContextInterceptor({ isTest: false } as AppConfigService);
    const okHost = createHost({
      requestId: 'req-log',
      originalUrl: '/api/v1/invitations/by-token/secret-tok',
    });
    const result = await lastValueFrom(
      interceptor.intercept(
        okHost.host as unknown as ExecutionContext,
        { handle: () => of({ ok: true }) } as CallHandler,
      ),
    );
    expect(result).toEqual({ ok: true });
    expect(logSpy).toHaveBeenCalledWith(
      expect.stringContaining('/api/v1/invitations/by-token/[REDACTED]'),
    );

    const errHost = createHost({
      requestId: 'req-404',
      originalUrl: '/api/v1/invitations/by-token/secret-tok/respond',
    });
    await expect(
      lastValueFrom(
        interceptor.intercept(
          errHost.host as unknown as ExecutionContext,
          { handle: () => throwError(() => new HttpException('nope', HttpStatus.NOT_FOUND)) } as CallHandler,
        ),
      ),
    ).rejects.toBeInstanceOf(HttpException);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('/api/v1/invitations/by-token/[REDACTED]/respond 404'),
    );

    await expect(
      lastValueFrom(
        interceptor.intercept(
          errHost.host as unknown as ExecutionContext,
          { handle: () => throwError(() => new Error('boom')) } as CallHandler,
        ),
      ),
    ).rejects.toThrow('boom');
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining(' 500 '));

    logSpy.mockRestore();
    warnSpy.mockRestore();
    errorSpy.mockRestore();
  });

  it('validates UUIDs and IANA timezones', () => {
    const pipe = new ParseUuidOrNotFoundPipe();
    const validUuid = '00000000-0000-4000-8000-000000000001';
    expect(pipe.transform(validUuid)).toBe(validUuid);
    expect(() => pipe.transform('not-a-uuid')).toThrow();

    expect(isValidIanaTimezone('Asia/Ho_Chi_Minh')).toBe(true);
    expect(isValidIanaTimezone('UTC')).toBe(true);
    expect(isValidIanaTimezone('Invalid/Zone')).toBe(false);
    expect(isValidIanaTimezone('')).toBe(false);
    expect(isValidIanaTimezone(123)).toBe(false);
  });
});
