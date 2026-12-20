const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { readFile, mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { PrismaClient } = require('@prisma/client');

test('MVP commitments and schedule over HTTP with PostgreSQL', { timeout: 30000 }, async (t) => {
  const scratch = await mkdtemp(path.join(tmpdir(), 'lockin-api-'));
  const capture = path.join(scratch, 'mail.jsonl');
  const child = spawn(process.execPath, ['dist/main.js'], {
    cwd: path.resolve(__dirname, '..'),
    env: { ...process.env, PORT: '0', NODE_ENV: 'test', NO_COLOR: '1', MAIL_CAPTURE_FILE: capture },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    await rm(scratch, { recursive: true, force: true });
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  let base;
  for (let i = 0; i < 150; i++) {
    const port = output.match(/(?:Swagger|Listening on):? http:\/\/[^:]+:(\d+)/)?.[1];
    if (port) { base = `http://127.0.0.1:${port}`; break; }
    if (child.exitCode !== null) assert.fail(`Server exited: ${output}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(base, `Server did not start: ${output}`);

  async function request(method, route, { body, status = 200, token, key, rawPath = false } = {}) {
    const url = rawPath ? `${base}${route}` : `${base}/api/v1${route}`;
    const response = await fetch(url, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(key ? { 'Idempotency-Key': key } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
    const data = await response.json();
    assert.equal(response.status, status, `${method} ${route}: ${JSON.stringify(data)}`);
    return data;
  }

  const readMail = async () => (await readFile(capture, 'utf8')).trim().split('\n').map(JSON.parse);
  async function login(label) {
    const email = `${label}-${randomUUID()}@example.com`;
    await request('POST', '/auth/otp/request', { body: { email } });
    const otp = (await readMail()).find((mail) => mail.to === email)?.text.match(/\b\d{6}\b/)?.[0];
    assert.ok(otp, 'Expected a captured OTP email');
    const result = await request('POST', '/auth/otp/verify', { body: { email, code: otp, displayName: label } });
    return { token: result.accessToken, email, id: result.user.id };
  }

  const { token } = await login('creator');
  const { token: outsider } = await login('outsider');
  const { token: invited, email: invitee } = await login('invitee');
  const now = Date.now();
  const body = {
    purpose: 'Review algorithms',
    startsAt: new Date(now + 3_600_000).toISOString(),
    endsAt: new Date(now + 7_200_000).toISOString(),
    displayTimezone: 'Asia/Ho_Chi_Minh',
    inviteeEmails: [invitee],
  };
  const key = randomUUID();

  assert.equal((await request('POST', '/commitments', { body, status: 401 })).code, 'AUTH_REQUIRED');
  assert.equal((await request('POST', '/commitments', { token, body: { ...body, endsAt: body.startsAt }, status: 400 })).code, 'VALIDATION_ERROR');
  assert.equal((await request('POST', '/commitments', { token, body: { ...body, displayTimezone: 'Not/A_Timezone' }, status: 400 })).code, 'VALIDATION_ERROR');
  assert.equal((await request('POST', '/commitments', { token, body, key: 'x'.repeat(129), status: 400 })).code, 'VALIDATION_ERROR');
  assert.equal((await request('GET', '/commitments/not-a-uuid', { token, status: 404 })).code, 'NOT_FOUND');
  const created = await request('POST', '/commitments', { token, body, key, status: 201 });
  assert.equal(created.effectiveStatus, 'scheduled');
  assert.equal(created.version, 1);
  assert.deepEqual(created.roster.map(({ role }) => role), ['creator']);
  assert.equal(created.invitations[0].targetEmail, invitee);
  assert.equal(created.invitations[0].effectiveStatus, 'pending');
  assert.ok(created.inviteUrl);

  // Public HTTPS invite landing page: outside /api/v1, no auth, hands the token to the app.
  const inviteToken = created.inviteUrl.split('/').at(-1);
  const landing = await fetch(`${base}/invite/${inviteToken}`, { headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 14)' } });
  assert.equal(landing.status, 200);
  assert.match(landing.headers.get('content-type'), /^text\/html/);
  assert.equal(landing.headers.get('cache-control'), 'no-store');
  const landingHtml = await landing.text();
  assert.ok(landingHtml.includes(`url=lockin://invite/${inviteToken}`));
  assert.ok(landingHtml.includes(`intent://invite/${inviteToken}#Intent;scheme=lockin;package=com.lockin4everyung.lockin;end`));
  assert.ok(!landingHtml.includes(body.purpose) && !landingHtml.includes(invitee) && !/<script/i.test(landingHtml));
  const badLanding = await fetch(`${base}/invite/${encodeURIComponent('<b>x</b>"onload=1')}`);
  assert.equal(badLanding.status, 404);
  assert.ok(!(await badLanding.text()).includes('onload'));
  assert.equal((await fetch(`${base}/api/v1/invite/${inviteToken}`)).status, 404);
  assert.deepEqual(await request('POST', '/commitments', { token, body, key, status: 201 }), created);
  assert.equal((await readMail()).filter((mail) => mail.to === invitee && mail.subject.startsWith('LockIn study invite')).length, 1);
  const conflict = await request('POST', '/commitments', { token, body: { ...body, purpose: 'Changed' }, key, status: 409 });
  assert.equal(conflict.code, 'REQUEST_CONFLICT');

  const route = `/commitments/${created.id}`;
  await request('GET', route, { token: outsider, status: 404 });
  assert.equal((await request('GET', route, { token })).inviteUrl, created.inviteUrl);

  // Conditional GET ETag -> 304 Not Modified on unchanged commitment, 200 after update
  const firstGet = await fetch(`${base}/api/v1${route}`, { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(firstGet.status, 200);
  const etag = firstGet.headers.get('etag');
  assert.ok(etag, 'Expected ETag header on GET commitment');
  const notModified = await fetch(`${base}/api/v1${route}`, {
    headers: { Authorization: `Bearer ${token}`, 'If-None-Match': etag },
  });
  assert.equal(notModified.status, 304);
  assert.ok(Number.isFinite(Date.parse(notModified.headers.get('x-server-time'))));

  assert.deepEqual((await request('GET', '/schedule', { token: outsider })).items, []);
  assert.deepEqual((await request('GET', '/schedule?q=ALGORITHMS', { token })).items.map(({ id }) => id), [created.id]);
  for (const scope of ['all', 'upcoming']) {
    assert.deepEqual((await request('GET', `/schedule?scope=${scope}`, { token })).items.map(({ creatorName }) => creatorName), ['creator']);
  }

  const updated = await request('PATCH', route, { token, body: { version: 1, purpose: 'Graph algorithms' } });
  assert.equal(updated.version, 2);
  assert.equal(updated.purpose, 'Graph algorithms');
  const afterUpdate = await fetch(`${base}/api/v1${route}`, {
    headers: { Authorization: `Bearer ${token}`, 'If-None-Match': etag },
  });
  assert.equal(afterUpdate.status, 200);
  assert.notEqual(afterUpdate.headers.get('etag'), etag);
  const stale = await request('PATCH', route, { token, body: { version: 1, purpose: 'Stale change' }, status: 409 });
  assert.equal(stale.code, 'VERSION_CONFLICT');
  assert.equal((await request('GET', route, { token })).purpose, 'Graph algorithms');

  const invitation = (await request('GET', route, { token })).invitations[0];
  const inbox = '/me/invitations?status=pending';
  await request('GET', inbox, { status: 401 });
  await request('GET', '/me/invitations?status=accepted', { token: invited, status: 400 });
  const pending = await request('GET', inbox, { token: invited });
  assert.ok(Number.isFinite(Date.parse(pending.serverNow)));
  assert.deepEqual(pending.items, [{
    id: invitation.id, inviterName: 'creator', purpose: 'Graph algorithms',
    startsAt: body.startsAt, endsAt: body.endsAt, displayTimezone: body.displayTimezone,
    expiresAt: body.startsAt, status: 'pending',
  }]);
  assert.deepEqual((await request('GET', inbox, { token: outsider })).items, []);
  assert.deepEqual((await request('GET', inbox, { token })).items, []);
  const inviteRoute = `/invitations/by-token/${created.inviteUrl.split('/').at(-1)}`;
  const unavailable = await request('GET', inviteRoute, { token: outsider, status: 404 });
  assert.equal(unavailable.code, 'INVITE_UNAVAILABLE');
  const preview = await request('GET', inviteRoute, { token: invited });
  assert.equal(preview.purpose, 'Graph algorithms');
  assert.ok(!('roster' in preview));
  const byIdRoute = `/me/invitations/${invitation.id}`;
  assert.deepEqual(await request('GET', byIdRoute, { token: invited }), preview);
  assert.equal((await request('GET', byIdRoute, { token: outsider, status: 404 })).code, 'INVITE_UNAVAILABLE');
  assert.equal((await request('GET', byIdRoute, { token, status: 404 })).code, 'INVITE_UNAVAILABLE');
  await request('GET', byIdRoute, { status: 401 });
  assert.equal((await request('GET', '/me/invitations/not-a-uuid', { token: invited, status: 404 })).code, 'INVITE_UNAVAILABLE');
  assert.equal((await request('GET', `/me/invitations/${randomUUID()}`, { token: invited, status: 404 })).code, 'INVITE_UNAVAILABLE');
  const resend = `${route}/invitations/${invitation.id}/resend`;
  assert.equal((await request('POST', resend, { token, status: 409 })).code, 'COOLDOWN_ACTIVE');
  const db = new PrismaClient();
  t.after(() => db.$disconnect());
  await db.invitation.update({ where: { id: invitation.id }, data: { emailSentAt: new Date(now - 120_000) } });
  await request('POST', resend, { token: outsider, status: 404 });
  assert.deepEqual(await request('POST', resend, { token }), { sent: true });
  assert.ok((await readMail()).some((mail) => mail.to === invitee && mail.subject === 'LockIn study invite reminder' && mail.text.includes(created.inviteUrl)));
  const rsvp = { body: { action: 'accept' }, token: invited, key: randomUUID() };
  const responses = await Promise.all([
    request('POST', `${inviteRoute}/respond`, rsvp), request('POST', `${inviteRoute}/respond`, rsvp),
  ]);
  assert.equal(responses[0].response, 'accepted');
  assert.deepEqual(responses[0], responses[1]);
  assert.deepEqual((await request('GET', inbox, { token: invited })).items, []);
  const detail = await request('GET', route, { token: invited });
  assert.equal(detail.roster.length, 2);
  assert.equal((await request('GET', '/schedule?scope=upcoming', { token: invited })).items.find(({ id }) => id === created.id).creatorName, 'creator');
  assert.ok(!('invitations' in detail) && !('inviteUrl' in detail));
  await request('PATCH', route, { token, body: { version: 2, startsAt: new Date(now + 5_400_000).toISOString() } });
  const withdrew = await request('POST', `${route}/withdraw`, { token: invited });
  assert.equal(withdrew.response, 'declined');
  await request('GET', route, { token: invited, status: 404 });

  const cancelled = await request('POST', `${route}/cancel`, { token });
  assert.equal(cancelled.effectiveStatus, 'cancelled');
  assert.equal(cancelled.inviteUrl, null);
  await request('GET', inviteRoute, { token: invited, status: 404 });
  assert.deepEqual((await request('GET', '/schedule?scope=upcoming', { token })).items, []);
  assert.deepEqual((await request('GET', '/schedule?scope=history', { token })).items.map(({ id }) => id), [created.id]);

  const race = await request('POST', '/commitments', { token, body, status: 201 });
  const raceReply = `/invitations/by-token/${race.inviteUrl.split('/').at(-1)}/respond`;
  const [reply, cancelRace] = await Promise.all([
    fetch(`${base}/api/v1${raceReply}`, { method: 'POST', headers: { Authorization: `Bearer ${invited}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'accept' }) }),
    request('POST', `/commitments/${race.id}/cancel`, { token }),
  ]);
  assert.equal(cancelRace.effectiveStatus, 'cancelled');
  const replyBody = await reply.json();
  const racedSlot = await db.invitation.findUniqueOrThrow({ where: { id: race.invitations[0].id }, include: { membership: true } });
  if (reply.status === 200) {
    assert.equal(replyBody.response, 'accepted');
    assert.equal(racedSlot.membership.response, 'accepted');
  } else {
    assert.equal(reply.status, 404);
    assert.equal(replyBody.code, 'INVITE_UNAVAILABLE');
    assert.ok(racedSlot.revokedAt);
  }

  assert.deepEqual((await request('GET', inbox, { token: invited })).items, []);

  // Respond from the "waiting for you" list by invitation ID (no token needed)
  const byId = await request('POST', '/commitments', { token, body: { ...body, purpose: 'Answer by id' }, status: 201 });
  const byIdInvitation = byId.invitations[0].id;
  assert.deepEqual((await request('GET', inbox, { token: invited })).items.map(({ id }) => id), [byIdInvitation]);
  const byIdReply = `/me/invitations/${byIdInvitation}/respond`;
  assert.equal((await request('POST', byIdReply, { token: outsider, body: { action: 'accept' }, status: 404 })).code, 'INVITE_UNAVAILABLE');
  assert.equal((await request('POST', byIdReply, { token, body: { action: 'accept' }, status: 404 })).code, 'INVITE_UNAVAILABLE');
  assert.equal((await request('POST', byIdReply, { token: invited, body: { action: 'maybe' }, status: 400 })).code, 'VALIDATION_ERROR');
  const byIdKey = randomUUID();
  const byIdReplies = await Promise.all(Array.from({ length: 2 }, () =>
    request('POST', byIdReply, { token: invited, body: { action: 'accept' }, key: byIdKey })));
  assert.equal(byIdReplies[0].commitmentId, byId.id);
  assert.equal(byIdReplies[0].response, 'accepted');
  assert.deepEqual(byIdReplies[0], byIdReplies[1]);
  assert.deepEqual(await request('POST', byIdReply, { token: invited, body: { action: 'accept' }, key: byIdKey }), byIdReplies[0]);
  assert.equal((await request('POST', byIdReply, { token: invited, body: { action: 'decline' }, key: byIdKey, status: 409 })).code, 'REQUEST_CONFLICT');
  assert.equal((await request('POST', byIdReply, { token: invited, body: { action: 'decline' }, status: 404 })).code, 'INVITE_UNAVAILABLE');
  assert.equal((await request('GET', `/me/invitations/${byIdInvitation}`, { token: invited, status: 404 })).code, 'INVITE_UNAVAILABLE');
  assert.equal((await request('GET', `/commitments/${byId.id}`, { token: invited })).roster.length, 2);
  assert.deepEqual((await request('GET', inbox, { token: invited })).items, []);
  await request('POST', `/commitments/${byId.id}/cancel`, { token });

  const participation = await request('POST', '/commitments', { token, body, status: 201 });
  const p = `/commitments/${participation.id}`;
  assert.equal((await request('POST', `${p}/check-in`, { token, status: 409 })).code, 'WINDOW_CLOSED');
  await request('POST', `${p}/check-in`, { token: outsider, status: 404 });
  const setWindow = (startOffset, endOffset) => db.commitment.update({ where: { id: participation.id }, data: {
    startsAt: new Date(Date.now() + startOffset), endsAt: new Date(Date.now() + endOffset),
  } });
  await db.invitation.update({ where: { id: participation.invitations[0].id }, data: { expiresAt: new Date(now - 60_000) } });
  assert.deepEqual((await request('GET', inbox, { token: invited })).items, []);
  const expiredById = `/me/invitations/${participation.invitations[0].id}`;
  assert.equal((await request('GET', expiredById, { token: invited, status: 404 })).code, 'INVITE_UNAVAILABLE');
  assert.equal((await request('POST', `${expiredById}/respond`, { token: invited, body: { action: 'accept' }, status: 404 })).code, 'INVITE_UNAVAILABLE');
  await setWindow(-60_000, 3_600_000);
  const checkInKey = randomUUID();
  const checkIns = await Promise.all(Array.from({ length: 2 }, () =>
    request('POST', `${p}/check-in`, { token, key: checkInKey })));
  assert.equal(checkIns[0].classification, 'on_time');
  assert.deepEqual(checkIns[0], checkIns[1]);
  assert.equal(await db.checkIn.count({ where: { membership: { commitmentId: participation.id } } }), 1);
  assert.equal((await request('POST', `${p}/outcome`, { token, body: { value: 'completed' }, status: 409 })).code, 'WINDOW_CLOSED');
  await setWindow(-7_200_000, -3_600_000);
  await request('POST', `${p}/outcome`, { token, body: { value: 'left_early' }, status: 409 });
  const completion = await request('POST', `${p}/outcome`, { token, body: { value: 'completed' }, key: randomUUID() });
  assert.equal(completion.value, 'completed');
  const history = await request('GET', '/schedule?scope=history&filter=completed', { token });
  assert.deepEqual(history.items.map(({ id }) => id), [participation.id]);
  assert.equal(history.items[0].attendanceState, 'confirmed');
  assert.equal(history.items[0].creatorName, 'creator');
  assert.equal(history.nextCursor, null);

  // Cursor pagination on /schedule
  const page1 = await request('GET', '/schedule?limit=1', { token });
  assert.equal(page1.items.length, 1);
  assert.ok(page1.nextCursor);
  const page2 = await request('GET', `/schedule?limit=1&cursor=${page1.nextCursor}`, { token });
  assert.equal(page2.items.length, 1);
  assert.notEqual(page2.items[0].id, page1.items[0].id);

  // Outbox rows persisted and marked sent
  const sentOutboxCount = await db.mailOutbox.count({ where: { to: invitee, status: 'sent' } });
  assert.ok(sentOutboxCount >= 2);

  const early = await request('POST', '/commitments', { token, body, status: 201 });
  await db.commitment.update({ where: { id: early.id }, data: { startsAt: new Date(Date.now() - 600_000) } });
  const earlyRoute = `/commitments/${early.id}`;
  await request('POST', `${earlyRoute}/outcome`, { token, body: { value: 'left_early' }, status: 409 });
  assert.equal((await request('POST', `${earlyRoute}/check-in`, { token })).classification, 'late');
  assert.equal((await request('POST', `${earlyRoute}/outcome`, { token, body: { value: 'left_early' } })).value, 'left_early');

  // creatorName is part of the schedule ETag: a creator rename invalidates cached pages
  const scheduleUrl = `${base}/api/v1/schedule?scope=history`;
  const scheduleGet = await fetch(scheduleUrl, { headers: { Authorization: `Bearer ${token}` } });
  const scheduleEtag = scheduleGet.headers.get('etag');
  assert.ok(scheduleEtag);
  assert.equal((await fetch(scheduleUrl, { headers: { Authorization: `Bearer ${token}`, 'If-None-Match': scheduleEtag } })).status, 304);
  await request('PATCH', '/me', { token, body: { displayName: 'Renamed creator' } });
  const renamed = await fetch(scheduleUrl, { headers: { Authorization: `Bearer ${token}`, 'If-None-Match': scheduleEtag } });
  assert.equal(renamed.status, 200);
  assert.ok((await renamed.json()).items.every(({ creatorName }) => creatorName === 'Renamed creator'));

  const ui = await fetch(`${base}/api/docs`);
  assert.equal(ui.status, 200);
  assert.match(await ui.text(), /swagger-ui/);
  const spec = await request('GET', '/api/docs-json', { rawPath: true });
  assert.ok(spec.paths['/api/v1/schedule'].get);
  assert.ok(spec.paths['/api/v1/me/invitations'].get);
  assert.ok(spec.paths['/api/v1/me/invitations/{invitationId}'].get);
  assert.ok(spec.paths['/api/v1/me/invitations/{invitationId}/respond'].post);
  assert.ok(spec.paths['/api/v1/commitments/{id}/cancel'].post);
  // Nullable primitives are documented as nullable strings/numbers, not `object`
  const schemas = spec.components.schemas;
  for (const [schema, field, type] of [
    ['UserProfileDto', 'displayName', 'string'], ['RosterMemberDto', 'displayName', 'string'],
    ['RosterMemberDto', 'respondedAt', 'string'], ['CommitmentDetailDto', 'color', 'string'],
    ['CommitmentDetailDto', 'inviteUrl', 'string'], ['ScheduleItemDto', 'creatorName', 'string'],
    ['ScheduleItemDto', 'cancelledAt', 'string'], ['ScheduleItemDto', 'acceptedCount', 'number'],
    ['ScheduleResponseDto', 'nextCursor', 'string'], ['UpdateCommitmentDto', 'color', 'string'],
  ]) {
    assert.equal(schemas[schema].properties[field].type, type, `${schema}.${field}`);
    assert.equal(schemas[schema].properties[field].nullable, true, `${schema}.${field}`);
  }
});
