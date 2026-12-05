import { HttpStatus } from '@nestjs/common';
import { AuthUser } from '../../src/auth/auth.types';
import { CommitmentsMapper } from '../../src/commitments/commitments.mapper';
import {
  CommitmentsRepository,
  CommitmentWithRelations,
  ScheduleRow,
} from '../../src/commitments/commitments.repository';
import { CommitmentsService } from '../../src/commitments/commitments.service';
import { ScheduleQueryService } from '../../src/commitments/schedule-query.service';
import { IdempotencyService } from '../../src/common/idempotency.service';
import { TokenCryptoService } from '../../src/common/token-crypto.service';
import { AppConfigService } from '../../src/config/app-config.service';
import { MailOutboxService } from '../../src/mail/mail-outbox.service';
import { MailTemplateService } from '../../src/mail/mail-template.service';
import { PrismaService } from '../../src/prisma/prisma.service';

const tokenCrypto = new TokenCryptoService({
  inviteTokenSecret: 'unit-test-secret-key-at-least-32-chars!!',
  inviteLinkBaseUrl: 'lockin://invite',
} as AppConfigService);

function makeUser(id: string, email: string, displayName: string | null, now: Date) {
  return { id, email, displayName, createdAt: now, updatedAt: now };
}

function makeMembership(
  id: string,
  commitmentId: string,
  response: 'pending' | 'accepted' | 'declined',
  now: Date,
  userId: string | null = null,
) {
  return {
    id,
    commitmentId,
    userId,
    role: 'invitee' as const,
    response,
    respondedAt: response === 'pending' ? null : now,
    createdAt: now,
  };
}

function buildCommitment(overrides: Partial<CommitmentWithRelations> = {}): CommitmentWithRelations {
  const now = new Date('2026-12-01T09:00:00.000Z');
  const rawToken = tokenCrypto.generateInviteToken();
  return {
    id: '00000000-0000-4000-8000-000000000001',
    creatorId: 'creator-id',
    purpose: 'Study OS',
    startsAt: new Date(Date.now() + 3_600_000),
    endsAt: new Date(Date.now() + 7_200_000),
    displayTimezone: 'Asia/Ho_Chi_Minh',
    color: '#4F46E5',
    version: 1,
    scheduleChangedAt: null,
    cancelledAt: null,
    createdAt: now,
    updatedAt: now,
    memberships: [
      {
        id: 'm1',
        commitmentId: '00000000-0000-4000-8000-000000000001',
        userId: 'creator-id',
        role: 'creator',
        response: 'accepted',
        respondedAt: now,
        createdAt: now,
        user: makeUser('creator-id', 'creator@hcmut.edu.vn', 'Minh', now),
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
        user: makeUser('invitee-id', 'friend@hcmut.edu.vn', 'Friend', now),
        checkIn: { id: 'ci-1', membershipId: 'm2', confirmedAt: now, classification: 'on_time', createdAt: now },
        outcome: { id: 'out-1', membershipId: 'm2', value: 'completed', reportedAt: now, createdAt: now },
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
        expiresAt: new Date(Date.now() + 3_600_000),
        revokedAt: null,
        createdAt: now,
        membership: makeMembership('m2', '00000000-0000-4000-8000-000000000001', 'accepted', now, 'invitee-id'),
      },
    ],
    inviteLink: {
      commitmentId: '00000000-0000-4000-8000-000000000001',
      tokenHash: tokenCrypto.sha256Hex(rawToken),
      encryptedToken: tokenCrypto.encryptInviteToken(rawToken),
      revokedAt: null,
      createdAt: now,
    },
    ...overrides,
  };
}

describe('CommitmentsMapper', () => {
  const mapper = new CommitmentsMapper(tokenCrypto);

  it('maps creator vs invitee views and invitation effective statuses', () => {
    const now = new Date('2026-12-01T09:00:00.000Z');
    const c = buildCommitment({
      startsAt: new Date('2026-12-01T10:00:00.000Z'),
      endsAt: new Date('2026-12-01T11:00:00.000Z'),
      invitations: [
        {
          id: 'inv-acc',
          commitmentId: 'c1',
          membershipId: 'm2',
          targetEmail: 'a@b.com',
          emailSentAt: now,
          lastResentAt: null,
          expiresAt: new Date('2026-12-01T10:00:00.000Z'),
          revokedAt: null,
          createdAt: now,
          membership: makeMembership('m2', 'c1', 'accepted', now, 'invitee-id'),
        },
        {
          id: 'inv-rev',
          commitmentId: 'c1',
          membershipId: 'm3',
          targetEmail: 'b@b.com',
          emailSentAt: null,
          lastResentAt: null,
          expiresAt: new Date('2026-12-01T10:00:00.000Z'),
          revokedAt: now,
          createdAt: now,
          membership: makeMembership('m3', 'c1', 'declined', now),
        },
        {
          id: 'inv-dec',
          commitmentId: 'c1',
          membershipId: 'm4',
          targetEmail: 'c@b.com',
          emailSentAt: now,
          lastResentAt: now,
          expiresAt: new Date('2026-12-01T10:00:00.000Z'),
          revokedAt: null,
          createdAt: now,
          membership: makeMembership('m4', 'c1', 'declined', now),
        },
        {
          id: 'inv-exp',
          commitmentId: 'c1',
          membershipId: 'm5',
          targetEmail: 'd@b.com',
          emailSentAt: now,
          lastResentAt: null,
          expiresAt: new Date('2026-12-01T08:00:00.000Z'),
          revokedAt: null,
          createdAt: now,
          membership: makeMembership('m5', 'c1', 'pending', now),
        },
        {
          id: 'inv-pen',
          commitmentId: 'c1',
          membershipId: 'm6',
          targetEmail: 'e@b.com',
          emailSentAt: now,
          lastResentAt: null,
          expiresAt: new Date('2026-12-01T10:00:00.000Z'),
          revokedAt: null,
          createdAt: now,
          membership: makeMembership('m6', 'c1', 'pending', now),
        },
      ],
    });

    const creatorView = mapper.toDetailDto(c, 'creator-id', now);
    expect(creatorView.myRole).toBe('creator');
    expect(creatorView.inviteUrl).toMatch(/^lockin:\/\/invite\//);
    expect(creatorView.invitations?.map((i) => i.effectiveStatus)).toEqual([
      'accepted',
      'revoked',
      'declined',
      'expired',
      'pending',
    ]);

    const inviteeView = mapper.toDetailDto(c, 'invitee-id', now);
    expect(inviteeView.myRole).toBe('invitee');
    expect('inviteUrl' in inviteeView).toBe(false);
    expect('invitations' in inviteeView).toBe(false);
    expect(inviteeView.roster).toHaveLength(2);
    expect(inviteeView.roster[1].checkIn?.classification).toBe('on_time');
    expect(inviteeView.roster[1].outcome?.value).toBe('completed');
  });

  it('maps schedule rows across ended, cancelled, and pending states', () => {
    const now = new Date('2026-12-01T12:00:00.000Z');
    const endedRow: ScheduleRow = {
      id: 'c1',
      creatorId: 'u1',
      purpose: 'Math',
      startsAt: new Date('2026-12-01T10:00:00.000Z'),
      endsAt: new Date('2026-12-01T11:00:00.000Z'),
      displayTimezone: 'Asia/Ho_Chi_Minh',
      color: null,
      version: 1,
      scheduleChangedAt: null,
      cancelledAt: null,
      memberships: [{ role: 'creator', checkIn: null, outcome: null }],
      _count: { memberships: 2 },
    };
    const endedDto = mapper.toScheduleItemDto(endedRow, now);
    expect(endedDto.effectiveStatus).toBe('ended');
    expect(endedDto.attendanceState).toBe('not_confirmed');
    expect(endedDto.outcomeState).toBe('unconfirmed');
    expect(endedDto.acceptedCount).toBe(2);

    const cancelledDto = mapper.toScheduleItemDto(
      { ...endedRow, cancelledAt: now },
      new Date('2026-12-01T09:00:00.000Z'),
    );
    expect(cancelledDto.effectiveStatus).toBe('cancelled');
    expect(cancelledDto.acceptedCount).toBeNull();
    expect(cancelledDto.attendanceState).toBe('pending');
    expect(cancelledDto.outcomeState).toBe('pending');
  });
});

describe('CommitmentsService', () => {
  const creator: AuthUser = { userId: 'creator-id', email: 'creator@hcmut.edu.vn' };
  const invitee: AuthUser = { userId: 'invitee-id', email: 'friend@hcmut.edu.vn' };

  function makeHarness(tx: Record<string, unknown>, existingCommitment?: CommitmentWithRelations) {
    const prisma = {
      lockCommitment: jest.fn().mockResolvedValue(undefined),
    } as unknown as PrismaService;
    const repository = {
      findDetailById: jest.fn().mockResolvedValue(existingCommitment ?? buildCommitment()),
    } as unknown as CommitmentsRepository;
    const mapper = new CommitmentsMapper(tokenCrypto);
    const idempotency = {
      execute: jest.fn(async ({ handler, statusCode = 200 }) => ({
        statusCode,
        body: await handler(tx, new Date()),
        replayed: false,
      })),
    } as unknown as IdempotencyService;
    const mailOutbox = {
      enqueue: jest.fn().mockResolvedValue('mail-1'),
      dispatchAfterCommit: jest.fn().mockResolvedValue(undefined),
    } as unknown as MailOutboxService;
    const mailTemplates = new MailTemplateService();

    const service = new CommitmentsService(
      prisma,
      repository,
      mapper,
      idempotency,
      mailOutbox,
      mailTemplates,
      tokenCrypto,
    );
    return { service, prisma, repository, idempotency, mailOutbox };
  }

  it('validates create inputs, creates commitment & dispatches invites', async () => {
    const startsAt = new Date(Date.now() + 3_600_000).toISOString();
    const endsAt = new Date(Date.now() + 7_200_000).toISOString();
    const tx = {
      user: { findUnique: jest.fn().mockResolvedValue({ displayName: 'Minh' }) },
      commitment: { create: jest.fn().mockResolvedValue({ id: '00000000-0000-4000-8000-000000000001' }) },
      membership: { create: jest.fn().mockResolvedValue({ id: 'mem-1' }) },
      invitation: { create: jest.fn().mockResolvedValue({ id: 'inv-1' }) },
    };
    const { service, mailOutbox } = makeHarness(tx);

    // Self-invite rejected
    await expect(
      service.create(creator, {
        purpose: 'Study',
        startsAt,
        endsAt,
        displayTimezone: 'Asia/Ho_Chi_Minh',
        inviteeEmails: [creator.email],
      }),
    ).rejects.toMatchObject({ status: HttpStatus.BAD_REQUEST });

    // endsAt <= startsAt rejected
    await expect(
      service.create(creator, {
        purpose: 'Study',
        startsAt: endsAt,
        endsAt: startsAt,
        displayTimezone: 'Asia/Ho_Chi_Minh',
        inviteeEmails: ['friend@hcmut.edu.vn'],
      }),
    ).rejects.toMatchObject({ status: HttpStatus.BAD_REQUEST });

    // Past startsAt rejected
    await expect(
      service.create(creator, {
        purpose: 'Study',
        startsAt: new Date(Date.now() - 60_000).toISOString(),
        endsAt,
        displayTimezone: 'Asia/Ho_Chi_Minh',
        inviteeEmails: ['friend@hcmut.edu.vn'],
      }),
    ).rejects.toMatchObject({ status: HttpStatus.BAD_REQUEST });

    // Valid creation
    const detail = await service.create(creator, {
      purpose: 'Study OS',
      startsAt,
      endsAt,
      displayTimezone: 'Asia/Ho_Chi_Minh',
      inviteeEmails: ['friend@hcmut.edu.vn'],
    });
    expect(detail.purpose).toBe('Study OS');
    expect(mailOutbox.enqueue).toHaveBeenCalledTimes(1);
    expect(mailOutbox.dispatchAfterCommit).toHaveBeenCalledWith(['mail-1']);
  });

  it('enforces findOne visibility rules', async () => {
    const existing = buildCommitment();
    const { service, repository } = makeHarness({}, existing);

    expect((await service.findOne(creator, existing.id)).myRole).toBe('creator');
    expect((await service.findOne(invitee, existing.id)).myRole).toBe('invitee');
    await expect(
      service.findOne({ userId: 'stranger', email: 's@hcmut.edu.vn' }, existing.id),
    ).rejects.toMatchObject({ status: HttpStatus.NOT_FOUND });

    (repository.findDetailById as jest.Mock).mockResolvedValueOnce(null);
    await expect(service.findOne(creator, existing.id)).rejects.toMatchObject({
      status: HttpStatus.NOT_FOUND,
    });
  });

  it('handles update guards, rescheduling, and invitee additions/revocations', async () => {
    const existing = buildCommitment();
    const tx = {
      user: { findUnique: jest.fn().mockResolvedValue({ displayName: 'Minh' }) },
      commitment: { update: jest.fn().mockResolvedValue({}) },
      inviteLink: { update: jest.fn().mockResolvedValue({}) },
      membership: {
        create: jest.fn().mockResolvedValue({ id: 'mem-new' }),
        update: jest.fn().mockResolvedValue({}),
      },
      invitation: {
        create: jest.fn().mockResolvedValue({ id: 'inv-new' }),
        update: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findMany: jest.fn().mockResolvedValue([{ targetEmail: 'friend@hcmut.edu.vn' }]),
      },
    };
    const { service, repository, mailOutbox } = makeHarness(tx, existing);

    // Non-creator forbidden
    await expect(service.update(invitee, existing.id, { version: 1, purpose: 'Nope' })).rejects.toMatchObject({
      status: HttpStatus.FORBIDDEN,
    });

    // Version conflict
    await expect(service.update(creator, existing.id, { version: 99, purpose: 'Stale' })).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
    });

    // Cancelled cannot be edited
    (repository.findDetailById as jest.Mock).mockResolvedValueOnce(buildCommitment({ cancelledAt: new Date() }));
    await expect(service.update(creator, existing.id, { version: 1, purpose: 'X' })).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
    });

    // Past modify cutoff cannot be edited
    (repository.findDetailById as jest.Mock).mockResolvedValueOnce(
      buildCommitment({ startsAt: new Date(Date.now() + 60_000), endsAt: new Date(Date.now() + 3_600_000) }),
    );
    await expect(service.update(creator, existing.id, { version: 1, purpose: 'Late' })).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
    });

    // Valid reschedule + add new invitee + revoke old invitee
    const nextStart = new Date(Date.now() + 10_800_000).toISOString();
    const nextEnd = new Date(Date.now() + 14_400_000).toISOString();
    await service.update(creator, existing.id, {
      version: 1,
      purpose: 'Updated OS',
      startsAt: nextStart,
      endsAt: nextEnd,
      inviteeEmails: ['newfriend@hcmut.edu.vn'],
    });
    expect(tx.invitation.update).toHaveBeenCalledTimes(1); // revoked friend@hcmut.edu.vn
    expect(tx.invitation.create).toHaveBeenCalledTimes(1); // added newfriend@hcmut.edu.vn
    expect(tx.invitation.updateMany).toHaveBeenCalledTimes(1); // updated pending expiresAt
    expect(mailOutbox.enqueue).toHaveBeenCalledTimes(2); // 1 new invite + 1 scheduleUpdated
    expect(mailOutbox.dispatchAfterCommit).toHaveBeenCalledTimes(1);
  });

  it('cancels commitment and enforces cancel guards', async () => {
    const existing = buildCommitment();
    const tx = {
      commitment: { update: jest.fn().mockResolvedValue({}) },
      inviteLink: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      invitation: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    };
    const { service, repository } = makeHarness(tx, existing);

    await expect(service.cancel(invitee, existing.id)).rejects.toMatchObject({ status: HttpStatus.FORBIDDEN });

    (repository.findDetailById as jest.Mock).mockResolvedValueOnce(buildCommitment({ cancelledAt: new Date() }));
    await expect(service.cancel(creator, existing.id)).rejects.toMatchObject({ status: HttpStatus.CONFLICT });

    await service.cancel(creator, existing.id);
    expect(tx.commitment.update).toHaveBeenCalledTimes(1);
    expect(tx.inviteLink.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.invitation.updateMany).toHaveBeenCalledTimes(1);
  });

  it('allows accepted invitee to withdraw after schedule change and rejects invalid states', async () => {
    const futureStart = new Date(Date.now() + 3_600_000);
    const tx = {
      commitment: { findUnique: jest.fn() },
      membership: { findFirst: jest.fn(), update: jest.fn().mockResolvedValue({}) },
    };
    const { service } = makeHarness(tx);

    // Not found
    tx.commitment.findUnique.mockResolvedValueOnce(null);
    await expect(service.withdrawAfterChange(invitee, 'c1')).rejects.toMatchObject({ status: 404 });

    // No schedule change
    tx.commitment.findUnique.mockResolvedValueOnce({
      id: 'c1',
      cancelledAt: null,
      scheduleChangedAt: null,
      startsAt: futureStart,
    });
    await expect(service.withdrawAfterChange(invitee, 'c1')).rejects.toMatchObject({ status: 409 });

    // Already started
    tx.commitment.findUnique.mockResolvedValueOnce({
      id: 'c1',
      cancelledAt: null,
      scheduleChangedAt: new Date(),
      startsAt: new Date(Date.now() - 1000),
    });
    await expect(service.withdrawAfterChange(invitee, 'c1')).rejects.toMatchObject({ status: 409 });

    // Not an accepted invitee
    tx.commitment.findUnique.mockResolvedValueOnce({
      id: 'c1',
      cancelledAt: null,
      scheduleChangedAt: new Date(),
      startsAt: futureStart,
    });
    tx.membership.findFirst.mockResolvedValueOnce(null);
    await expect(service.withdrawAfterChange(invitee, 'c1')).rejects.toMatchObject({ status: 403 });

    // Valid withdrawal
    tx.commitment.findUnique.mockResolvedValueOnce({
      id: 'c1',
      cancelledAt: null,
      scheduleChangedAt: new Date(),
      startsAt: futureStart,
    });
    tx.membership.findFirst.mockResolvedValueOnce({ id: 'm2' });
    const res = await service.withdrawAfterChange(invitee, 'c1');
    expect(res.response).toBe('declined');
    expect(tx.membership.update).toHaveBeenCalledTimes(1);
  });
});

describe('ScheduleQueryService', () => {
  const actor: AuthUser = { userId: 'u1', email: 'u1@hcmut.edu.vn' };

  it('builds filters, sorting, and cursor pagination properly', async () => {
    const row = (id: string): ScheduleRow => ({
      id,
      creatorId: 'u1',
      purpose: 'Algorithms',
      startsAt: new Date(Date.now() + 3_600_000),
      endsAt: new Date(Date.now() + 7_200_000),
      displayTimezone: 'Asia/Ho_Chi_Minh',
      color: null,
      version: 1,
      scheduleChangedAt: null,
      cancelledAt: null,
      memberships: [{ role: 'creator', checkIn: null, outcome: null }],
      _count: { memberships: 1 },
    });

    const repo = {
      findSchedulePage: jest.fn().mockResolvedValue([row('c1'), row('c2'), row('c3')]),
    } as unknown as CommitmentsRepository;
    const svc = new ScheduleQueryService(repo, new CommitmentsMapper(tokenCrypto));

    const page1 = await svc.getSchedule(actor, { scope: 'upcoming', status: 'scheduled', q: 'Algo', limit: 2 });
    expect(page1.items).toHaveLength(2);
    expect(page1.nextCursor).toBe('c2');
    expect(repo.findSchedulePage).toHaveBeenCalledWith(
      expect.objectContaining({ direction: 'asc', take: 3 }),
    );

    (repo.findSchedulePage as jest.Mock).mockResolvedValueOnce([row('c3')]);
    const page2 = await svc.getSchedule(actor, {
      scope: 'history',
      status: 'ended',
      filter: 'unconfirmed',
      cursor: 'c2',
      limit: 2,
    });
    expect(page2.items).toHaveLength(1);
    expect(page2.nextCursor).toBeNull();
    expect(repo.findSchedulePage).toHaveBeenLastCalledWith(
      expect.objectContaining({ direction: 'desc', cursor: 'c2' }),
    );

    // Exercise remaining status/filter branches
    (repo.findSchedulePage as jest.Mock).mockResolvedValue([]);
    await svc.getSchedule(actor, { status: 'active', filter: 'completed' });
    await svc.getSchedule(actor, { status: 'cancelled', filter: 'left_early' });
    await svc.getSchedule(actor, { filter: 'not_confirmed' });
  });
});
