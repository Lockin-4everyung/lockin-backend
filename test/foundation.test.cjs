const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { test } = require('node:test');

const {
  classifyCheckInTime,
  computeEffectiveStatus,
  isBeforeModifyCutoff,
} = require('../dist/common/time');
const { hashCommandPayload } = require('../dist/common/idempotency.service');
const { validateEnv } = require('../dist/config/app-config');

test('validateEnv enforces strong secrets in production and allows dev defaults', () => {
  assert.throws(
    () => validateEnv({ NODE_ENV: 'production', DATABASE_URL: 'postgresql://localhost/db' }),
    /JWT_ACCESS_SECRET is required in production/,
  );
  assert.throws(
    () =>
      validateEnv({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://localhost/db',
        JWT_ACCESS_SECRET: 'lockin-local-dev-access-secret-key-2026',
        INVITE_TOKEN_SECRET: 'a'.repeat(32),
      }),
    /JWT_ACCESS_SECRET must be a strong secret/,
  );
  assert.throws(
    () =>
      validateEnv({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://localhost/db',
        JWT_ACCESS_SECRET: 'a'.repeat(32),
      }),
    /INVITE_TOKEN_SECRET is required in production/,
  );
  const prod = validateEnv({
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://localhost/db',
    JWT_ACCESS_SECRET: 'a'.repeat(32),
    INVITE_TOKEN_SECRET: 'b'.repeat(32),
    MAIL_CAPTURE_FILE: '/tmp/should-be-ignored',
  });
  assert.equal(prod.mailCaptureFile, undefined);
  assert.equal(prod.port, 3000);

  const dev = validateEnv({
    NODE_ENV: 'development',
    DATABASE_URL: 'postgresql://localhost/db',
  });
  assert.ok(dev.jwtAccessSecret.length >= 32);
  assert.equal(dev.inviteTokenSecret, dev.jwtAccessSecret);
});

test('time helpers enforce exact LockIn boundary rules', () => {
  const start = new Date('2026-12-01T10:00:00.000Z');
  const end = new Date('2026-12-01T11:00:00.000Z');
  const minus5m = new Date('2026-12-01T09:55:00.000Z');
  const minus5mMinus1ms = new Date('2026-12-01T09:54:59.999Z');
  const plus5m = new Date('2026-12-01T10:05:00.000Z');
  const plus5mPlus1ms = new Date('2026-12-01T10:05:00.001Z');
  const endMinus1ms = new Date('2026-12-01T10:59:59.999Z');

  assert.equal(computeEffectiveStatus(start, end, null, minus5m), 'scheduled');
  assert.equal(computeEffectiveStatus(start, end, null, start), 'active');
  assert.equal(computeEffectiveStatus(start, end, null, end), 'ended');
  assert.equal(computeEffectiveStatus(start, end, new Date(), start), 'cancelled');

  assert.equal(isBeforeModifyCutoff(start, null, minus5mMinus1ms), true);
  assert.equal(isBeforeModifyCutoff(start, null, minus5m), false);
  assert.equal(isBeforeModifyCutoff(start, new Date(), minus5mMinus1ms), false);

  assert.equal(classifyCheckInTime(start, end, minus5mMinus1ms), null);
  assert.equal(classifyCheckInTime(start, end, minus5m), 'on_time');
  assert.equal(classifyCheckInTime(start, end, plus5m), 'on_time');
  assert.equal(classifyCheckInTime(start, end, plus5mPlus1ms), 'late');
  assert.equal(classifyCheckInTime(start, end, endMinus1ms), 'late');
  assert.equal(classifyCheckInTime(start, end, end), null);
});

test('hashCommandPayload canonicalizes object key order', () => {
  const h1 = hashCommandPayload({ a: 1, b: { y: 2, x: 3 }, omitted: undefined });
  const h2 = hashCommandPayload({ b: { x: 3, y: 2 }, a: 1 });
  assert.equal(h1, h2);
});

test('GET /health connects to PostgreSQL', { timeout: 30000 }, async (t) => {
  const child = spawn(process.execPath, ['dist/main.js'], {
    cwd: require('node:path').resolve(__dirname, '..'),
    env: { ...process.env, PORT: '0', NO_COLOR: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  t.after(async () => {
    if (child.exitCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
  });

  let base;
  for (let attempt = 0; attempt < 150; attempt++) {
    const match = output.match(/(?:Swagger|Listening on):? http:\/\/[^:]+:(\d+)/);
    if (match) { base = `http://127.0.0.1:${match[1]}`; break; }
    if (child.exitCode !== null) assert.fail(`Server exited: ${output}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(base, `Server failed to start: ${output}`);

  const res = await fetch(`${base}/health`);
  assert.equal(res.status, 200);
  assert.ok(res.headers.get('x-request-id'));
  assert.ok(Number.isFinite(Date.parse(res.headers.get('x-server-time'))));
  assert.ok(res.headers.get('x-content-type-options'));
  const body = await res.json();
  assert.equal(body.status, 'ok');
  assert.equal(body.db, 'up');
  assert.ok(Number.isFinite(Date.parse(body.serverNow)));

  const live = await fetch(`${base}/health/live`);
  assert.equal(live.status, 200);
  assert.equal((await live.json()).status, 'ok');

  const ready = await fetch(`${base}/health/ready`);
  assert.equal(ready.status, 200);
  assert.equal((await ready.json()).db, 'up');
});

test('Global error contract, validation error code, and rate limiting', { timeout: 30000 }, async (t) => {
  const child = spawn(process.execPath, ['dist/main.js'], {
    cwd: require('node:path').resolve(__dirname, '..'),
    env: { ...process.env, PORT: '0', NODE_ENV: 'test', NO_COLOR: '1', THROTTLE_LIMIT: '3', THROTTLE_TTL_MS: '60000' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  t.after(async () => {
    if (child.exitCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
  });

  let base;
  for (let attempt = 0; attempt < 150; attempt++) {
    const match = output.match(/(?:Swagger|Listening on):? http:\/\/[^:]+:(\d+)/);
    if (match) { base = `http://127.0.0.1:${match[1]}`; break; }
    if (child.exitCode !== null) assert.fail(`Server exited: ${output}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(base, `Server failed to start: ${output}`);

  // Validation error conforms to ApiErrorDto with VALIDATION_ERROR code and requestId
  const badRes = await fetch(`${base}/api/v1/auth/otp/request`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Request-Id': 'req-validation-check' },
    body: JSON.stringify({ email: 'not-an-email' }),
  });
  assert.equal(badRes.status, 400);
  const badBody = await badRes.json();
  assert.equal(badBody.code, 'VALIDATION_ERROR');
  assert.equal(badBody.requestId, 'req-validation-check');

  // Exhaust THROTTLE_LIMIT=3 -> 4th call gets 429 RATE_LIMITED
  await fetch(`${base}/api/v1/auth/otp/request`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  await fetch(`${base}/api/v1/auth/otp/request`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  const throttled = await fetch(`${base}/api/v1/auth/otp/request`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(throttled.status, 429);
  const throttledBody = await throttled.json();
  assert.equal(throttledBody.code, 'RATE_LIMITED');
});
