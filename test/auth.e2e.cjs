const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

test('Email OTP auth, JWT guard, profile, refresh rotation, and logout', { timeout: 30000 }, async (t) => {
  const captureFile = path.join(os.tmpdir(), `lockin-mail-${Date.now()}-${Math.random().toString(16).slice(2)}.jsonl`);
  t.after(() => {
    fs.rmSync(captureFile, { force: true });
  });

  const child = spawn(process.execPath, ['dist/main.js'], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env,
      PORT: '0',
      NODE_ENV: 'test',
      NO_COLOR: '1',
      MAIL_CAPTURE_FILE: captureFile,
    },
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

  async function req(method, urlPath, body, expectedStatus = 200, token) {
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(`${base}/api/v1${urlPath}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
    const data = await res.json();
    assert.equal(res.status, expectedStatus, `${method} ${urlPath}: ${JSON.stringify(data)}`);
    return data;
  }

  function readLastMail(email) {
    const lines = fs.readFileSync(captureFile, 'utf8').trim().split('\n').filter(Boolean);
    const matches = lines.map((l) => JSON.parse(l)).filter((m) => m.to === email);
    assert.ok(matches.length > 0, `No mail captured for ${email}`);
    return matches[matches.length - 1];
  }

  const email = `pilot-${Date.now()}@hcmut.edu.vn`;

  // Unauthenticated /me returns 401 AUTH_REQUIRED
  const unauth = await req('GET', '/me', undefined, 401);
  assert.equal(unauth.code, 'AUTH_REQUIRED');

  // Request OTP
  const otpRes = await req('POST', '/auth/otp/request', { email: ` ${email.toUpperCase()} ` }, 200);
  assert.equal(otpRes.expiresInSeconds, 600);

  const mail = readLastMail(email);
  const codeMatch = mail.text.match(/\b(\d{6})\b/);
  assert.ok(codeMatch, `OTP not found in mail: ${mail.text}`);
  const code = codeMatch[1];

  // Wrong code fails with 401 INVALID_OTP
  const wrong = await req('POST', '/auth/otp/verify', { email, code: '000000' }, 401);
  assert.equal(wrong.code, 'INVALID_OTP');

  // Valid code succeeds
  const tokens = await req('POST', '/auth/otp/verify', { email, code, displayName: 'Minh Phan' }, 200);
  assert.ok(tokens.accessToken);
  assert.ok(tokens.refreshToken);
  assert.equal(tokens.user.email, email);
  assert.equal(tokens.user.displayName, 'Minh Phan');

  // Reusing consumed OTP fails
  await req('POST', '/auth/otp/verify', { email, code }, 401);

  // /me and PATCH /me
  const me = await req('GET', '/me', undefined, 200, tokens.accessToken);
  assert.equal(me.id, tokens.user.id);
  const updated = await req('PATCH', '/me', { displayName: 'Minh HCMUT' }, 200, tokens.accessToken);
  assert.equal(updated.displayName, 'Minh HCMUT');

  // Refresh rotates token and invalidates old refreshToken
  const rotated = await req('POST', '/auth/refresh', { refreshToken: tokens.refreshToken }, 200);
  assert.notEqual(rotated.refreshToken, tokens.refreshToken);
  await req('POST', '/auth/refresh', { refreshToken: tokens.refreshToken }, 401);

  // Logout revokes current refreshToken
  const out = await req('POST', '/auth/logout', { refreshToken: rotated.refreshToken }, 200, rotated.accessToken);
  assert.equal(out.loggedOut, true);
  await req('POST', '/auth/refresh', { refreshToken: rotated.refreshToken }, 401);

  // OTP_MAX_ATTEMPTS persists across wrong attempts and locks out even the valid code
  const bruteEmail = `brute-${Date.now()}@hcmut.edu.vn`;
  await req('POST', '/auth/otp/request', { email: bruteEmail }, 200);
  const bruteMail = readLastMail(bruteEmail);
  const bruteCode = bruteMail.text.match(/\b(\d{6})\b/)[1];
  const wrongCode = bruteCode === '000000' ? '999999' : '000000';
  for (let i = 0; i < 5; i++) {
    const attempt = await req('POST', '/auth/otp/verify', { email: bruteEmail, code: wrongCode }, 401);
    assert.equal(attempt.code, 'INVALID_OTP');
  }
  const lockedOut = await req('POST', '/auth/otp/verify', { email: bruteEmail, code: bruteCode }, 401);
  assert.equal(lockedOut.code, 'INVALID_OTP');
  assert.match(lockedOut.message, /maximum attempts/i);

  // Concurrent refresh race: strictly one succeeds, reuse revokes the token family
  const raceEmail = `race-${Date.now()}@hcmut.edu.vn`;
  await req('POST', '/auth/otp/request', { email: raceEmail }, 200);
  const raceCode = readLastMail(raceEmail).text.match(/\b(\d{6})\b/)[1];
  const initialTokens = await req('POST', '/auth/otp/verify', { email: raceEmail, code: raceCode }, 200);

  const [r1, r2] = await Promise.all([
    fetch(`${base}/api/v1/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: initialTokens.refreshToken }),
    }),
    fetch(`${base}/api/v1/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: initialTokens.refreshToken }),
    }),
  ]);
  const statuses = [r1.status, r2.status].sort();
  assert.deepEqual(statuses, [200, 401]);
  const winnerBody = r1.status === 200 ? await r1.json() : await r2.json();
  // Because the losing concurrent call replayed an already-rotated token, the family was revoked.
  await req('POST', '/auth/refresh', { refreshToken: winnerBody.refreshToken }, 401);
});
