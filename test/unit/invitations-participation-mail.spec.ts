import { HttpStatus } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { AuthUser } from '../../src/auth/auth.types';
import { IdempotencyService } from '../../src/common/idempotency.service';
import { TokenCryptoService } from '../../src/common/token-crypto.service';
import { AppConfigService } from '../../src/config/app-config.service';
import { InvitationsRepository, MAX_PENDING_INVITATIONS } from '../../src/invitations/invitations.repository';
import { InvitationsService } from '../../src/invitations/invitations.service';
import { MailOutboxService } from '../../src/mail/mail-outbox.service';
import { MailTemplateService } from '../../src/mail/mail-template.service';
import { MAIL_TRANSPORT } from '../../src/mail/mail-transport.interface';
import { MailService } from '../../src/mail/mail.service';
import { CompositeMailTransport } from '../../src/mail/transports/composite-mail.transport';
import { DevLogMailTransport } from '../../src/mail/transports/dev-log-mail.transport';
import { FileCaptureMailTransport } from '../../src/mail/transports/file-capture-mail.transport';
import {
  MailjetHttpMailTransport,
  parseMailFrom,
} from '../../src/mail/transports/mailjet-http-mail.transport';
import {
  SMTP_CONNECTION_TIMEOUT_MS,
  SMTP_GREETING_TIMEOUT_MS,
  SMTP_SOCKET_TIMEOUT_MS,
  SmtpMailTransport,
} from '../../src/mail/transports/smtp-mail.transport';
import { ParticipationService } from '../../src/participation/participation.service';
import { PrismaService } from '../../src/prisma/prisma.service';

const tokenCrypto = new TokenCryptoService({
  inviteTokenSecret: 'unit-test-secret-key-at-least-32-chars!!',
  inviteLinkBaseUrl: 'lockin://invite',
} as AppConfigService);

describe('InvitationsService', () => {
  const actor: AuthUser = { userId: 'u2', email: 'friend@hcmut.edu.vn' };
  const creator: AuthUser = { userId: 'u1', email: 'creator@hcmut.edu.vn' };

  it('lists pending invitations, previews by token, responds, and resends with cooldown', async () => {
    const startsAt = new Date(Date.now() + 3_600_000);
    const endsAt = new Date(Date.now() + 7_200_000);
    const rawToken = tokenCrypto.generateInviteToken();
    const encryptedToken = tokenCrypto.encryptInviteToken(rawToken);

    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      inviteLink: { findUnique: jest.fn() },
      invitation: { findFirst: jest.fn(), update: jest.fn().mockResolvedValue({}) },
      membership: { update: jest.fn().mockResolvedValue({}) },
      commitment: { findUnique: jest.fn() },
    };

    const prisma = {
      invitation: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'inv-1',
            expiresAt: startsAt,
            commitment: {
              purpose: 'Study DB',
              startsAt,
              endsAt,
              displayTimezone: 'Asia/Ho_Chi_Minh',
              creator: { displayName: null },
            },
          },
        ]),
        findFirst: jest.fn(),
      },
    } as unknown as PrismaService;
    const repository = new InvitationsRepository(prisma);

    const commands = {
      execute: jest.fn(async ({ handler }) => ({
        statusCode: 200,
        body: await handler(tx, new Date()),
        replayed: false,
      })),
    } as unknown as IdempotencyService;
    const mailOutbox = {
      enqueue: jest.fn().mockResolvedValue('mail-1'),
      dispatchAfterCommit: jest.fn().mockResolvedValue(undefined),
    } as unknown as MailOutboxService;

    const service = new InvitationsService(
      repository,
      commands,
      mailOutbox,
      new MailTemplateService(),
      tokenCrypto,
    );

    // listPending applies bounded take
    const pending = await service.listPending(actor);
    expect(pending.items).toHaveLength(1);
    expect(pending.items[0].inviterName).toBe('LockIn member');
    expect(prisma.invitation.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ take: MAX_PENDING_INVITATIONS }),
    );

    // preview unavailable vs found
    (prisma.invitation.findFirst as jest.Mock).mockResolvedValueOnce(null);
    await expect(service.preview(actor, rawToken)).rejects.toMatchObject({ status: HttpStatus.NOT_FOUND });

    (prisma.invitation.findFirst as jest.Mock).mockResolvedValueOnce({
      commitment: {
        purpose: 'Study DB',
        startsAt,
        endsAt,
        displayTimezone: 'Asia/Ho_Chi_Minh',
        creator: { displayName: 'Minh' },
      },
    });
    const preview = await service.preview(actor, rawToken);
    expect(preview.inviterName).toBe('Minh');

    // respond missing link
    tx.inviteLink.findUnique.mockResolvedValueOnce(null);
    await expect(service.respond(actor, rawToken, 'accept')).rejects.toMatchObject({ status: 404 });

    // respond accept
    tx.inviteLink.findUnique.mockResolvedValueOnce({ commitmentId: 'c1' });
    tx.invitation.findFirst.mockResolvedValueOnce({ commitmentId: 'c1', membershipId: 'm2' });
    const accepted = await service.respond(actor, rawToken, 'accept');
    expect(accepted.response).toBe('accepted');
    expect(tx.membership.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'm2' }, data: expect.objectContaining({ response: 'accepted' }) }),
    );

    // resend cooldown active
    tx.invitation.findFirst.mockResolvedValueOnce({
      id: 'inv-1',
      targetEmail: actor.email,
      emailSentAt: new Date(),
      lastResentAt: null,
      commitment: { inviteLink: { encryptedToken } },
    });
    await expect(service.resend(creator, 'c1', 'inv-1')).rejects.toMatchObject({ status: HttpStatus.CONFLICT });

    // resend allowed after cooldown
    tx.invitation.findFirst.mockResolvedValueOnce({
      id: 'inv-1',
      targetEmail: actor.email,
      emailSentAt: new Date(Date.now() - 120_000),
      lastResentAt: null,
      commitment: { inviteLink: { encryptedToken } },
    });
    const resent = await service.resend(creator, 'c1', 'inv-1', 'idem-resend-1');
    expect(resent).toEqual({ sent: true });
    expect(mailOutbox.enqueue).toHaveBeenCalledTimes(1);
    expect(mailOutbox.dispatchAfterCommit).toHaveBeenCalledWith(['mail-1']);

    // Replayed resend skips outbox dispatch
    (commands.execute as jest.Mock).mockResolvedValueOnce({
      statusCode: 200,
      body: { sent: true },
      replayed: true,
    });
    expect(await service.resend(creator, 'c1', 'inv-1', 'idem-resend-1')).toEqual({ sent: true });
    expect(mailOutbox.dispatchAfterCommit).toHaveBeenCalledTimes(1);
  });
});

describe('InvitationsService by invitation ID', () => {
  const invitee: AuthUser = { userId: 'u2', email: 'friend@hcmut.edu.vn' };
  const startsAt = new Date(Date.now() + 3_600_000);
  const endsAt = new Date(Date.now() + 7_200_000);
  const activeSlot = {
    id: 'inv-1',
    commitmentId: 'c1',
    membershipId: 'm2',
    commitment: {
      purpose: 'Study DB',
      startsAt,
      endsAt,
      displayTimezone: 'Asia/Ho_Chi_Minh',
      creator: { displayName: null },
    },
  };

  function setup() {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      invitation: { findFirst: jest.fn(), findUnique: jest.fn() },
      membership: { update: jest.fn().mockResolvedValue({}) },
    };
    const prisma = { invitation: { findFirst: jest.fn() } } as unknown as PrismaService;
    const commands = {
      execute: jest.fn(async ({ handler }) => ({
        statusCode: 200,
        body: await handler(tx, new Date()),
        replayed: false,
      })),
    } as unknown as IdempotencyService;
    const service = new InvitationsService(
      new InvitationsRepository(prisma),
      commands,
      {} as MailOutboxService,
      new MailTemplateService(),
      tokenCrypto,
    );
    return { tx, prisma, commands, service };
  }

  it('previews only an active slot bound to the signed-in email', async () => {
    const { prisma, service } = setup();
    (prisma.invitation.findFirst as jest.Mock).mockResolvedValueOnce(activeSlot);
    const preview = await service.previewById(invitee, 'inv-1');
    expect(preview).toEqual({
      inviterName: 'LockIn member',
      purpose: 'Study DB',
      startsAt: startsAt.toISOString(),
      endsAt: endsAt.toISOString(),
      displayTimezone: 'Asia/Ho_Chi_Minh',
      policy: { respondBefore: startsAt.toISOString() },
    });
    const where = (prisma.invitation.findFirst as jest.Mock).mock.calls[0][0].where;
    expect(where).toMatchObject({
      id: 'inv-1',
      targetEmail: invitee.email,
      revokedAt: null,
      expiresAt: { gt: expect.any(Date) },
      membership: { response: 'pending' },
      commitment: { cancelledAt: null, inviteLink: { revokedAt: null } },
    });

    // Wrong email / expired / answered all resolve to no row -> INVITE_UNAVAILABLE 404
    (prisma.invitation.findFirst as jest.Mock).mockResolvedValueOnce(null);
    await expect(service.previewById(invitee, 'inv-1')).rejects.toMatchObject({
      status: HttpStatus.NOT_FOUND,
      response: expect.objectContaining({ code: 'INVITE_UNAVAILABLE' }),
    });
  });

  it('responds under the same command, lock and re-check as the token flow', async () => {
    const { tx, commands, service } = setup();

    tx.invitation.findUnique.mockResolvedValueOnce(null);
    await expect(service.respondById(invitee, 'missing', 'accept')).rejects.toMatchObject({
      status: HttpStatus.NOT_FOUND,
    });

    tx.invitation.findUnique.mockResolvedValueOnce({ commitmentId: 'c1' });
    tx.invitation.findFirst.mockResolvedValueOnce(null);
    await expect(service.respondById(invitee, 'inv-1', 'accept')).rejects.toMatchObject({
      status: HttpStatus.NOT_FOUND,
    });
    expect(tx.membership.update).not.toHaveBeenCalled();

    tx.invitation.findUnique.mockResolvedValueOnce({ commitmentId: 'c1' });
    tx.invitation.findFirst.mockResolvedValueOnce(activeSlot);
    const declined = await service.respondById(invitee, 'inv-1', 'decline', 'idem-1');
    expect(declined).toMatchObject({ commitmentId: 'c1', response: 'declined' });
    expect(tx.$queryRaw).toHaveBeenCalled();
    expect(tx.invitation.findFirst).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 'inv-1', targetEmail: invitee.email }),
      }),
    );
    expect(tx.membership.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'm2' },
        data: expect.objectContaining({ response: 'declined', userId: 'u2' }),
      }),
    );
    expect(commands.execute).toHaveBeenLastCalledWith(
      expect.objectContaining({
        command: 'respond_invitation',
        requestId: 'idem-1',
        payload: { invitationId: 'inv-1', action: 'decline' },
      }),
    );
  });

  it('replays a stored receipt only while the slot still belongs to the actor', async () => {
    const { tx, commands, service } = setup();
    const stored = { commitmentId: 'c1', response: 'accepted', respondedAt: startsAt.toISOString() };
    (commands.execute as jest.Mock).mockImplementation(async ({ onReplayCheck }) => {
      await onReplayCheck(tx, new Date());
      return { statusCode: 200, body: stored, replayed: true };
    });

    tx.invitation.findFirst.mockResolvedValueOnce({ id: 'inv-1' });
    expect(await service.respondById(invitee, 'inv-1', 'accept', 'idem-2')).toEqual(stored);
    expect(tx.invitation.findFirst).toHaveBeenLastCalledWith({
      where: {
        id: 'inv-1',
        targetEmail: invitee.email,
        revokedAt: null,
        membership: { userId: 'u2' },
        commitment: { cancelledAt: null, inviteLink: { revokedAt: null } },
      },
    });

    tx.invitation.findFirst.mockResolvedValueOnce(null);
    await expect(service.respondById(invitee, 'inv-1', 'accept', 'idem-2')).rejects.toMatchObject({
      status: HttpStatus.NOT_FOUND,
    });
  });
});

describe('ParticipationService', () => {
  const actor: AuthUser = { userId: 'u1', email: 'u1@hcmut.edu.vn' };

  function makeService(tx: Record<string, unknown>) {
    const commands = {
      execute: jest.fn(async ({ handler }) => ({ statusCode: 200, body: await handler(tx, new Date()), replayed: false })),
    } as unknown as IdempotencyService;
    return new ParticipationService(commands);
  }

  it('handles check-in window validation, idempotency, and cancelled/missing guards', async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      membership: { findFirst: jest.fn() },
      checkIn: { create: jest.fn() },
    };
    const svc = makeService(tx);

    // Not found
    tx.membership.findFirst.mockResolvedValueOnce(null);
    await expect(svc.checkIn(actor, 'c1')).rejects.toMatchObject({ status: 404 });

    // Cancelled
    tx.membership.findFirst.mockResolvedValueOnce({
      id: 'm1',
      commitment: { cancelledAt: new Date(), startsAt: new Date(), endsAt: new Date() },
      checkIn: null,
      outcome: null,
    });
    await expect(svc.checkIn(actor, 'c1')).rejects.toMatchObject({ status: 409 });

    // Outside window (too early)
    tx.membership.findFirst.mockResolvedValueOnce({
      id: 'm1',
      commitment: {
        cancelledAt: null,
        startsAt: new Date(Date.now() + 3_600_000),
        endsAt: new Date(Date.now() + 7_200_000),
      },
      checkIn: null,
      outcome: null,
    });
    await expect(svc.checkIn(actor, 'c1')).rejects.toMatchObject({ status: 409 });

    // Existing check-in returns idempotently
    const existingTime = new Date();
    tx.membership.findFirst.mockResolvedValueOnce({
      id: 'm1',
      commitment: { cancelledAt: null, startsAt: new Date(), endsAt: new Date(Date.now() + 3_600_000) },
      checkIn: { confirmedAt: existingTime, classification: 'on_time' },
      outcome: null,
    });
    expect(await svc.checkIn(actor, 'c1')).toEqual({
      confirmedAt: existingTime.toISOString(),
      classification: 'on_time',
    });

    // Valid on-time check-in
    tx.membership.findFirst.mockResolvedValueOnce({
      id: 'm1',
      commitment: {
        cancelledAt: null,
        startsAt: new Date(Date.now() + 60_000),
        endsAt: new Date(Date.now() + 3_600_000),
      },
      checkIn: null,
      outcome: null,
    });
    tx.checkIn.create.mockImplementationOnce(async ({ data }) => data);
    const created = await svc.checkIn(actor, 'c1');
    expect(created.classification).toBe('on_time');
  });

  it('enforces outcome reporting rules (check-in required, left_early vs completed, conflict)', async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      membership: { findFirst: jest.fn() },
      outcome: { create: jest.fn() },
    };
    const svc = makeService(tx);
    const now = new Date();

    // Must check in first
    tx.membership.findFirst.mockResolvedValueOnce({
      id: 'm1',
      commitment: { cancelledAt: null, startsAt: new Date(Date.now() - 3_600_000), endsAt: new Date(Date.now() - 1000) },
      checkIn: null,
      outcome: null,
    });
    await expect(svc.reportOutcome(actor, 'c1', 'completed')).rejects.toMatchObject({ status: 409 });

    // Conflicting repeat outcome
    tx.membership.findFirst.mockResolvedValueOnce({
      id: 'm1',
      commitment: { cancelledAt: null, startsAt: now, endsAt: now },
      checkIn: { confirmedAt: now, classification: 'on_time' },
      outcome: { value: 'left_early', reportedAt: now },
    });
    await expect(svc.reportOutcome(actor, 'c1', 'completed')).rejects.toMatchObject({ status: 409 });

    // Idempotent same outcome
    tx.membership.findFirst.mockResolvedValueOnce({
      id: 'm1',
      commitment: { cancelledAt: null, startsAt: now, endsAt: now },
      checkIn: { confirmedAt: now, classification: 'on_time' },
      outcome: { value: 'completed', reportedAt: now },
    });
    expect(await svc.reportOutcome(actor, 'c1', 'completed')).toEqual({
      value: 'completed',
      reportedAt: now.toISOString(),
    });

    // Cannot report completed before end
    tx.membership.findFirst.mockResolvedValueOnce({
      id: 'm1',
      commitment: { cancelledAt: null, startsAt: new Date(Date.now() - 60_000), endsAt: new Date(Date.now() + 60_000) },
      checkIn: { confirmedAt: now, classification: 'on_time' },
      outcome: null,
    });
    await expect(svc.reportOutcome(actor, 'c1', 'completed')).rejects.toMatchObject({ status: 409 });

    // Can report left_early before end
    tx.membership.findFirst.mockResolvedValueOnce({
      id: 'm1',
      commitment: { cancelledAt: null, startsAt: new Date(Date.now() - 60_000), endsAt: new Date(Date.now() + 60_000) },
      checkIn: { confirmedAt: now, classification: 'on_time' },
      outcome: null,
    });
    tx.outcome.create.mockImplementationOnce(async ({ data }) => data);
    expect((await svc.reportOutcome(actor, 'c1', 'left_early')).value).toBe('left_early');

    // Can report completed after end
    tx.membership.findFirst.mockResolvedValueOnce({
      id: 'm1',
      commitment: { cancelledAt: null, startsAt: new Date(Date.now() - 3_600_000), endsAt: new Date(Date.now() - 1000) },
      checkIn: { confirmedAt: now, classification: 'on_time' },
      outcome: null,
    });
    tx.outcome.create.mockImplementationOnce(async ({ data }) => data);
    expect((await svc.reportOutcome(actor, 'c1', 'completed')).value).toBe('completed');
  });
});

describe('MailService, MailTemplateService, MailOutboxService & Transports', () => {
  it('delegates to MAIL_TRANSPORT via NestJS TestingModule and renders all templates', async () => {
    const sent: unknown[] = [];
    const moduleRef = await Test.createTestingModule({
      providers: [
        MailService,
        MailTemplateService,
        {
          provide: MAIL_TRANSPORT,
          useValue: { send: async (mail: unknown) => sent.push(mail) },
        },
      ],
    }).compile();

    const mailService = moduleRef.get(MailService);
    const templates = moduleRef.get(MailTemplateService);

    await mailService.send(templates.otpVerification('student@hcmut.edu.vn', '654321'));
    await mailService.send(
      templates.studyInvite({
        to: 'f@hcmut.edu.vn',
        inviterLabel: 'Minh',
        purpose: 'OS',
        startsAt: '2026-12-01T10:00:00Z',
        endsAt: '2026-12-01T11:00:00Z',
        displayTimezone: 'Asia/Ho_Chi_Minh',
        inviteUrl: 'lockin://invite/abc',
      }),
    );
    await mailService.send(
      templates.scheduleUpdated({
        to: 'f@hcmut.edu.vn',
        inviterLabel: 'Minh',
        purpose: 'OS',
        startsAt: '2026-12-01T11:00:00Z',
        endsAt: '2026-12-01T12:00:00Z',
        displayTimezone: 'Asia/Ho_Chi_Minh',
      }),
    );
    await mailService.send(templates.inviteReminder('f@hcmut.edu.vn', 'lockin://invite/abc'));

    expect(sent).toHaveLength(4);
    await moduleRef.close();
  });

  it('enqueues, claims, delivers, retries with backoff, and marks terminal failure in MailOutboxService', async () => {
    const prisma = {
      $queryRaw: jest.fn(),
      mailOutbox: { update: jest.fn().mockResolvedValue({}) },
    } as unknown as PrismaService;
    const mailService = { send: jest.fn() } as unknown as MailService;
    const config = { isTest: true, smtpHost: undefined } as AppConfigService;

    const outbox = new MailOutboxService(prisma, mailService, config);

    const tx = { mailOutbox: { create: jest.fn().mockResolvedValue({ id: 'ob-1' }) } };
    expect(await outbox.enqueue(tx as never, { to: 'a@b.com', subject: 'Hi', text: 'Body' })).toBe('ob-1');

    // Successful targeted delivery
    (prisma.$queryRaw as jest.Mock).mockResolvedValueOnce([
      { id: 'ob-1', to: 'a@b.com', subject: 'Hi', text: 'Body', html: null, attempts: 0 },
    ]);
    (mailService.send as jest.Mock).mockResolvedValueOnce(undefined);
    await outbox.dispatchAfterCommit(['ob-1']);
    expect(prisma.mailOutbox.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'ob-1' }, data: expect.objectContaining({ status: 'sent', attempts: 1 }) }),
    );

    // Retryable failure (attempt 1 -> stays pending)
    (prisma.$queryRaw as jest.Mock).mockResolvedValueOnce([
      { id: 'ob-2', to: 'a@b.com', subject: 'Hi', text: 'Body', html: null, attempts: 0 },
    ]);
    (mailService.send as jest.Mock).mockRejectedValueOnce(new Error('SMTP timeout'));
    expect(await outbox.flushPending()).toBe(1);
    expect(prisma.mailOutbox.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: { id: 'ob-2' },
        data: expect.objectContaining({ status: 'pending', attempts: 1 }),
      }),
    );

    // Terminal failure (attempt 5 -> failed)
    (prisma.$queryRaw as jest.Mock).mockResolvedValueOnce([
      { id: 'ob-3', to: 'a@b.com', subject: 'Hi', text: 'Body', html: null, attempts: 4 },
    ]);
    (mailService.send as jest.Mock).mockRejectedValueOnce(new Error('Permanent bounce'));
    expect(await outbox.flushPending()).toBe(1);
    expect(prisma.mailOutbox.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: { id: 'ob-3' },
        data: expect.objectContaining({ status: 'failed', attempts: 5 }),
      }),
    );

    // Lifecycle init/destroy awaits in-flight flush
    let releaseSend!: () => void;
    const pendingSend = new Promise<void>((resolve) => {
      releaseSend = resolve;
    });
    (prisma.$queryRaw as jest.Mock).mockResolvedValueOnce([
      { id: 'ob-4', to: 'a@b.com', subject: 'Hi', text: 'Body', html: null, attempts: 0 },
    ]);
    (mailService.send as jest.Mock).mockReturnValueOnce(pendingSend);

    const nonTestOutbox = new MailOutboxService(prisma, mailService, { isTest: false } as AppConfigService);
    nonTestOutbox.onModuleInit();
    const flushPromise = nonTestOutbox.flushPending();
    let destroyResolved = false;
    const destroyPromise = nonTestOutbox.onModuleDestroy().then(() => {
      destroyResolved = true;
    });

    await Promise.resolve();
    expect(destroyResolved).toBe(false);
    releaseSend();
    await flushPromise;
    await destroyPromise;
    expect(destroyResolved).toBe(true);
  });

  it('delivers via Composite, DevLog, FileCapture (nested dir), and SmtpMailTransport with timeouts & close', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'lockin-mail-test-'));
    try {
      const file = path.join(dir, 'nested', 'dir', 'out.jsonl');
      const fileTransport = new FileCaptureMailTransport(file);
      const devTransport = new DevLogMailTransport(false);
      const closeSpy = jest.fn();
      const composite = new CompositeMailTransport([
        fileTransport,
        devTransport,
        { send: async () => undefined, close: closeSpy },
      ]);

      await composite.send({ to: 'a@b.com', subject: 'Code', text: '123456' });
      const raw = await readFile(file, 'utf8');
      expect(JSON.parse(raw.trim())).toMatchObject({ to: 'a@b.com', subject: 'Code', text: '123456' });

      await composite.close();
      expect(closeSpy).toHaveBeenCalledTimes(1);

      const smtp = new SmtpMailTransport('LockIn <no-reply@lockin.local>', {
        host: '127.0.0.1',
        port: 587,
        user: 'u',
        pass: 'p',
      });
      const options = (smtp as unknown as { transporter: { options: Record<string, unknown> } }).transporter.options;
      expect(options.connectionTimeout).toBe(SMTP_CONNECTION_TIMEOUT_MS);
      expect(options.greetingTimeout).toBe(SMTP_GREETING_TIMEOUT_MS);
      expect(options.socketTimeout).toBe(SMTP_SOCKET_TIMEOUT_MS);
      smtp.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('delivers via MailjetHttpMailTransport over HTTPS and surfaces HTTP/API errors', async () => {
    expect(parseMailFrom('LockIn <team@example.com>')).toEqual({
      Email: 'team@example.com',
      Name: 'LockIn',
    });
    expect(parseMailFrom('<team@example.com>')).toEqual({ Email: 'team@example.com' });
    expect(parseMailFrom('team@example.com')).toEqual({ Email: 'team@example.com' });

    const originalFetch = global.fetch;
    const mockFetch = jest.fn();
    global.fetch = mockFetch as unknown as typeof fetch;

    try {
      const transport = new MailjetHttpMailTransport('LockIn <sender@example.com>', {
        apiKey: 'mj-key',
        secretKey: 'mj-secret',
      });

      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ Messages: [{ Status: 'success' }] }),
      });

      await transport.send({
        to: 'student@hcmut.edu.vn',
        subject: 'OTP',
        text: '123456',
        html: '<p>123456</p>',
      });

      expect(mockFetch).toHaveBeenCalledWith(
        'https://api.mailjet.com/v3.1/send',
        expect.objectContaining({
          method: 'POST',
          headers: expect.objectContaining({
            'Content-Type': 'application/json',
            Authorization: `Basic ${Buffer.from('mj-key:mj-secret').toString('base64')}`,
          }),
        }),
      );

      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 401,
        json: async () => ({ ErrorMessage: 'Unauthorized' }),
      });
      await expect(
        transport.send({ to: 'a@b.com', subject: 'OTP', text: '123456' }),
      ).rejects.toThrow(/Mailjet API HTTP 401: Unauthorized/);

      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          Messages: [{ Status: 'error', Errors: [{ ErrorMessage: 'Sender not verified' }] }],
        }),
      });
      await expect(
        transport.send({ to: 'a@b.com', subject: 'OTP', text: '123456' }),
      ).rejects.toThrow(/Mailjet delivery rejected: Sender not verified/);
    } finally {
      global.fetch = originalFetch;
    }
  });
});
