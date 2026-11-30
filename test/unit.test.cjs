const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Test } = require('@nestjs/testing');

const { MailService } = require('../dist/mail/mail.service');
const { MAIL_TRANSPORT } = require('../dist/mail/mail-transport.interface');
const { MailTemplateService } = require('../dist/mail/mail-template.service');
const { CommitmentsMapper } = require('../dist/commitments/commitments.mapper');
const { TokenCryptoService } = require('../dist/common/token-crypto.service');
const { computeWeakEtag } = require('../dist/common/interceptors/etag.interceptor');

test('computeWeakEtag ignores serverNow jitter but detects payload changes', () => {
  const e1 = computeWeakEtag({ id: '1', version: 1, serverNow: '2026-12-01T10:00:00.000Z' });
  const e2 = computeWeakEtag({ id: '1', version: 1, serverNow: '2026-12-01T10:00:15.000Z' });
  const e3 = computeWeakEtag({ id: '1', version: 2, serverNow: '2026-12-01T10:00:15.000Z' });
  assert.equal(e1, e2);
  assert.notEqual(e1, e3);
  assert.match(e1, /^W\/"[A-Za-z0-9_-]+"$/);
});

test('MailService delegates to injected MAIL_TRANSPORT strategy via NestJS TestingModule', async () => {
  const sent = [];
  const moduleRef = await Test.createTestingModule({
    providers: [
      MailService,
      MailTemplateService,
      {
        provide: MAIL_TRANSPORT,
        useValue: {
          send: async (mail) => {
            sent.push(mail);
          },
        },
      },
    ],
  }).compile();

  const mailService = moduleRef.get(MailService);
  const templates = moduleRef.get(MailTemplateService);

  await mailService.send(templates.otpVerification('student@hcmut.edu.vn', '654321'));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'student@hcmut.edu.vn');
  assert.match(sent[0].text, /654321/);

  await moduleRef.close();
});

test('CommitmentsMapper hides invitations and inviteUrl from non-creator invitees', async () => {
  const mockConfig = {
    inviteTokenSecret: 'unit-test-secret-key-at-least-32-chars!!',
    inviteLinkBaseUrl: 'lockin://invite',
  };
  const tokenCrypto = new TokenCryptoService(mockConfig);
  const mapper = new CommitmentsMapper(tokenCrypto);

  const now = new Date('2026-12-01T09:00:00.000Z');
  const rawToken = tokenCrypto.generateInviteToken();
  const commitment = {
    id: '00000000-0000-4000-8000-000000000001',
    creatorId: 'creator-id',
    purpose: 'Study OS',
    startsAt: new Date('2026-12-01T10:00:00.000Z'),
    endsAt: new Date('2026-12-01T11:00:00.000Z'),
    displayTimezone: 'Asia/Ho_Chi_Minh',
    color: '#4F46E5',
    version: 1,
    scheduleChangedAt: null,
    cancelledAt: null,
    createdAt: new Date('2026-12-01T08:00:00.000Z'),
    updatedAt: new Date('2026-12-01T08:00:00.000Z'),
    memberships: [
      {
        id: 'm1',
        commitmentId: '00000000-0000-4000-8000-000000000001',
        userId: 'creator-id',
        role: 'creator',
        response: 'accepted',
        respondedAt: now,
        createdAt: now,
        user: { displayName: 'Minh' },
        checkIn: null,
        outcome: null,
      },
      {
        id: 'm2',
        commitmentId: '00000000-0000-4000-8000-000000000001',
        userId: 'invitee-id',
        role: 'invitee',
        response: 'accepted',
        respondedAt: now,
        createdAt: now,
        user: { displayName: 'Friend' },
        checkIn: null,
        outcome: null,
      },
    ],
    invitations: [
      {
        id: 'inv-1',
        commitmentId: '00000000-0000-4000-8000-000000000001',
        membershipId: 'm2',
        targetEmail: 'friend@hcmut.edu.vn',
        emailSentAt: now,
        lastResentAt: null,
        expiresAt: new Date('2026-12-01T10:00:00.000Z'),
        revokedAt: null,
        createdAt: now,
        membership: { response: 'accepted' },
      },
    ],
    inviteLink: {
      commitmentId: '00000000-0000-4000-8000-000000000001',
      tokenHash: tokenCrypto.sha256Hex(rawToken),
      encryptedToken: tokenCrypto.encryptInviteToken(rawToken),
      revokedAt: null,
      createdAt: now,
    },
  };

  const creatorView = mapper.toDetailDto(commitment, 'creator-id', now);
  assert.equal(creatorView.myRole, 'creator');
  assert.equal(creatorView.inviteUrl, `lockin://invite/${rawToken}`);
  assert.equal(creatorView.invitations?.length, 1);
  assert.equal(creatorView.invitations?.[0].effectiveStatus, 'accepted');

  const inviteeView = mapper.toDetailDto(commitment, 'invitee-id', now);
  assert.equal(inviteeView.myRole, 'invitee');
  assert.equal('inviteUrl' in inviteeView, false);
  assert.equal('invitations' in inviteeView, false);
  assert.equal(inviteeView.roster.length, 2);
});
