export type NodeEnv = 'development' | 'test' | 'production';

export interface AppConfig {
  nodeEnv: NodeEnv;
  port: number;
  databaseUrl: string;
  jwtAccessSecret: string;
  jwtAccessTtlSeconds: number;
  jwtRefreshTtlSeconds: number;
  inviteTokenSecret: string;
  inviteLinkBaseUrl: string;
  mailFrom: string;
  mailjetApiKey?: string;
  mailjetSecretKey?: string;
  smtpHost?: string;
  smtpPort: number;
  smtpUser?: string;
  smtpPass?: string;
  mailCaptureFile?: string;
  corsOrigins: string[] | true;
  enableSwagger: boolean;
  throttleTtlMs: number;
  throttleLimit: number;
  mailOutboxPollIntervalMs: number;
  sentryDsn?: string;
  sentryTracesSampleRate: number;
}

const DEV_FALLBACK_SECRET = 'lockin-local-dev-access-secret-key-2026';
const PLACEHOLDER_PREFIX = 'replace-with-';
const MIN_PRODUCTION_SECRET_LENGTH = 32;

function parsePositiveInt(raw: unknown, fallback: number, name: string): number {
  if (raw === undefined || raw === null || raw === '') {
    return fallback;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return value;
}

function parseSampleRate(raw: unknown, fallback: number, name: string): number {
  if (raw === undefined || raw === null || raw === '') {
    return fallback;
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error(`${name} must be a number between 0 and 1`);
  }
  return value;
}

function parsePort(raw: unknown): number {
  if (raw === undefined || raw === null || raw === '') {
    return 3000;
  }
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error('PORT must be an integer between 0 and 65535');
  }
  return port;
}

function parseNodeEnv(raw: unknown): NodeEnv {
  const value = typeof raw === 'string' && raw.trim() ? raw.trim() : 'development';
  if (value !== 'development' && value !== 'test' && value !== 'production') {
    throw new Error(`NODE_ENV must be one of development, test, production (got "${value}")`);
  }
  return value;
}

function assertStrongProductionSecret(value: string | undefined, name: string): string {
  const trimmed = value?.trim();
  if (!trimmed) {
    throw new Error(`${name} is required in production`);
  }
  if (
    trimmed.length < MIN_PRODUCTION_SECRET_LENGTH ||
    trimmed === DEV_FALLBACK_SECRET ||
    trimmed.startsWith(PLACEHOLDER_PREFIX)
  ) {
    throw new Error(
      `${name} must be a strong secret of at least ${MIN_PRODUCTION_SECRET_LENGTH} characters in production`,
    );
  }
  return trimmed;
}

export function validateEnv(raw: Record<string, unknown>): AppConfig {
  const nodeEnv = parseNodeEnv(raw.NODE_ENV);
  const isProd = nodeEnv === 'production';

  const databaseUrl = typeof raw.DATABASE_URL === 'string' ? raw.DATABASE_URL.trim() : '';
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required');
  }

  const rawJwtSecret =
    typeof raw.JWT_ACCESS_SECRET === 'string' ? raw.JWT_ACCESS_SECRET.trim() : '';
  const jwtAccessSecret = isProd
    ? assertStrongProductionSecret(rawJwtSecret, 'JWT_ACCESS_SECRET')
    : rawJwtSecret || DEV_FALLBACK_SECRET;

  const rawInviteSecret =
    typeof raw.INVITE_TOKEN_SECRET === 'string' ? raw.INVITE_TOKEN_SECRET.trim() : '';
  const inviteTokenSecret = isProd
    ? assertStrongProductionSecret(rawInviteSecret, 'INVITE_TOKEN_SECRET')
    : rawInviteSecret || jwtAccessSecret;

  const inviteLinkBaseUrl = (
    (typeof raw.INVITE_LINK_BASE_URL === 'string' && raw.INVITE_LINK_BASE_URL.trim()) ||
    'lockin://invite'
  ).replace(/\/+$/, '');

  const mailjetApiKey =
    typeof raw.MAILJET_API_KEY === 'string' && raw.MAILJET_API_KEY.trim()
      ? raw.MAILJET_API_KEY.trim()
      : undefined;
  const mailjetSecretKey =
    typeof raw.MAILJET_SECRET_KEY === 'string' && raw.MAILJET_SECRET_KEY.trim()
      ? raw.MAILJET_SECRET_KEY.trim()
      : undefined;
  if (Boolean(mailjetApiKey) !== Boolean(mailjetSecretKey)) {
    throw new Error('MAILJET_API_KEY and MAILJET_SECRET_KEY must both be set together');
  }

  const smtpHost =
    typeof raw.SMTP_HOST === 'string' && raw.SMTP_HOST.trim() ? raw.SMTP_HOST.trim() : undefined;
  const smtpUser =
    typeof raw.SMTP_USER === 'string' && raw.SMTP_USER.trim() ? raw.SMTP_USER.trim() : undefined;
  const smtpPass = typeof raw.SMTP_PASS === 'string' ? raw.SMTP_PASS : undefined;
  const mailCaptureFile =
    !isProd && typeof raw.MAIL_CAPTURE_FILE === 'string' && raw.MAIL_CAPTURE_FILE.trim()
      ? raw.MAIL_CAPTURE_FILE.trim()
      : undefined;

  const rawCors = typeof raw.CORS_ORIGINS === 'string' ? raw.CORS_ORIGINS.trim() : '';
  if (isProd && rawCors === '*') {
    throw new Error('CORS_ORIGINS cannot be "*" in production when credentials are enabled');
  }
  const corsOrigins: string[] | true =
    rawCors === ''
      ? isProd
        ? []
        : true
      : rawCors === '*'
        ? true
        : rawCors
            .split(',')
            .map((origin) => origin.trim())
            .filter(Boolean);

  const enableSwagger =
    typeof raw.ENABLE_SWAGGER === 'string' && raw.ENABLE_SWAGGER.trim() !== ''
      ? raw.ENABLE_SWAGGER.trim().toLowerCase() === 'true'
      : !isProd;

  const sentryDsn =
    typeof raw.SENTRY_DSN === 'string' && raw.SENTRY_DSN.trim() ? raw.SENTRY_DSN.trim() : undefined;

  const defaultThrottleLimit = nodeEnv === 'test' ? 1000 : 120;

  return {
    nodeEnv,
    port: parsePort(raw.PORT),
    databaseUrl,
    jwtAccessSecret,
    jwtAccessTtlSeconds: parsePositiveInt(
      raw.JWT_ACCESS_TTL_SECONDS,
      900,
      'JWT_ACCESS_TTL_SECONDS',
    ),
    jwtRefreshTtlSeconds: parsePositiveInt(
      raw.JWT_REFRESH_TTL_SECONDS,
      2592000,
      'JWT_REFRESH_TTL_SECONDS',
    ),
    inviteTokenSecret,
    inviteLinkBaseUrl,
    mailFrom:
      (typeof raw.MAIL_FROM === 'string' && raw.MAIL_FROM.trim()) ||
      'LockIn <no-reply@lockin.local>',
    mailjetApiKey,
    mailjetSecretKey,
    smtpHost,
    smtpPort: parsePositiveInt(raw.SMTP_PORT, 587, 'SMTP_PORT'),
    smtpUser,
    smtpPass,
    mailCaptureFile,
    corsOrigins,
    enableSwagger,
    throttleTtlMs: parsePositiveInt(raw.THROTTLE_TTL_MS, 60_000, 'THROTTLE_TTL_MS'),
    throttleLimit: parsePositiveInt(raw.THROTTLE_LIMIT, defaultThrottleLimit, 'THROTTLE_LIMIT'),
    mailOutboxPollIntervalMs: parsePositiveInt(
      raw.MAIL_OUTBOX_POLL_INTERVAL_MS,
      5_000,
      'MAIL_OUTBOX_POLL_INTERVAL_MS',
    ),
    sentryDsn,
    sentryTracesSampleRate: parseSampleRate(
      raw.SENTRY_TRACES_SAMPLE_RATE,
      isProd ? 0.2 : 0,
      'SENTRY_TRACES_SAMPLE_RATE',
    ),
  };
}
