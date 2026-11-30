import { HttpStatus, Injectable } from '@nestjs/common';
import {
  CheckIn,
  Commitment,
  Invitation,
  InviteLink,
  Membership,
  Outcome,
  Prisma,
  User,
} from '@prisma/client';
import { AuthUser } from '../auth/auth.types';
import { domainError, ErrorCode } from '../common/error-codes';
import { IdempotencyService } from '../common/idempotency.service';
import { computeEffectiveStatus, isBeforeModifyCutoff } from '../common/time';
import { TokenCryptoService } from '../common/token-crypto.service';
import { MailOutboxService } from '../mail/mail-outbox.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  CommitmentDetailDto,
  CreatorInvitationSummaryDto,
  RosterMemberDto,
  ScheduleItemDto,
  ScheduleResponseDto,
} from './dto/commitment.dto';
import { CreateCommitmentDto } from './dto/create-commitment.dto';
import { ScheduleQueryDto } from './dto/schedule-query.dto';
import { UpdateCommitmentDto } from './dto/update-commitment.dto';

type CommitmentWithRelations = Commitment & {
  memberships: Array<
    Membership & {
      user: User | null;
      checkIn: CheckIn | null;
      outcome: Outcome | null;
    }
  >;
  invitations: Array<Invitation & { membership: Membership }>;
  inviteLink: InviteLink | null;
};

@Injectable()
export class CommitmentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly idempotency: IdempotencyService,
    private readonly mailOutbox: MailOutboxService,
    private readonly tokenCrypto: TokenCryptoService,
  ) {}

  async create(
    actor: AuthUser,
    input: CreateCommitmentDto,
    requestId?: string,
  ): Promise<CommitmentDetailDto> {
    if (input.inviteeEmails.includes(actor.email)) {
      throw domainError(
        HttpStatus.BAD_REQUEST,
        ErrorCode.ValidationError,
        'You cannot invite your own email address',
      );
    }

    const startsAt = new Date(input.startsAt);
    const endsAt = new Date(input.endsAt);
    if (endsAt.getTime() <= startsAt.getTime()) {
      throw domainError(
        HttpStatus.BAD_REQUEST,
        ErrorCode.ValidationError,
        'endsAt must be after startsAt',
      );
    }

    const { body, replayed } = await this.idempotency.execute({
      actorId: actor.userId,
      requestId,
      command: 'create_commitment',
      payload: input,
      statusCode: HttpStatus.CREATED,
      handler: async (tx, tServer) => {
        if (startsAt.getTime() <= tServer.getTime()) {
          throw domainError(
            HttpStatus.BAD_REQUEST,
            ErrorCode.ValidationError,
            'startsAt must be in the future',
          );
        }

        const creator = await tx.user.findUnique({ where: { id: actor.userId } });
        const inviterLabel = creator?.displayName || actor.email;

        const rawToken = this.tokenCrypto.generateInviteToken();
        const inviteUrl = this.tokenCrypto.buildInviteUrl(rawToken);

        const created = await tx.commitment.create({
          data: {
            creatorId: actor.userId,
            purpose: input.purpose,
            startsAt,
            endsAt,
            displayTimezone: input.displayTimezone,
            color: input.color ?? null,
            inviteLink: {
              create: {
                tokenHash: this.tokenCrypto.sha256Hex(rawToken),
                encryptedToken: this.tokenCrypto.encryptInviteToken(rawToken),
              },
            },
          },
        });

        await tx.membership.create({
          data: {
            commitmentId: created.id,
            userId: actor.userId,
            role: 'creator',
            response: 'accepted',
            respondedAt: tServer,
          },
        });

        for (const email of input.inviteeEmails) {
          const membership = await tx.membership.create({
            data: {
              commitmentId: created.id,
              role: 'invitee',
              response: 'pending',
            },
          });
          await tx.invitation.create({
            data: {
              commitmentId: created.id,
              membershipId: membership.id,
              targetEmail: email,
              emailSentAt: tServer,
              expiresAt: startsAt,
            },
          });
          await this.mailOutbox.enqueue(tx, {
            to: email,
            subject: `LockIn study invite from ${inviterLabel}`,
            text: `${inviterLabel} invited you to "${input.purpose}" (${input.startsAt} - ${input.endsAt}, ${input.displayTimezone}). Open link in LockIn: ${inviteUrl}`,
          });
        }

        const full = await this.loadCommitment(tx, created.id);
        return this.toDetailDto(full, actor.userId, tServer) as unknown as Prisma.InputJsonValue;
      },
    });

    if (!replayed) {
      await this.mailOutbox.dispatchAfterCommit();
    }

    return body as unknown as CommitmentDetailDto;
  }

  async findOne(actor: AuthUser, id: string): Promise<CommitmentDetailDto> {
    const tServer = new Date();
    const commitment = await this.prisma.commitment.findUnique({
      where: { id },
      include: {
        memberships: {
          include: { user: true, checkIn: true, outcome: true },
          orderBy: { createdAt: 'asc' },
        },
        invitations: {
          include: { membership: true },
          orderBy: { createdAt: 'asc' },
        },
        inviteLink: true,
      },
    });

    if (!commitment) {
      throw domainError(HttpStatus.NOT_FOUND, ErrorCode.NotFound, 'Commitment not found');
    }

    const myMembership = commitment.memberships.find(
      (m) => m.userId === actor.userId && (m.role === 'creator' || m.response === 'accepted'),
    );
    if (!myMembership) {
      throw domainError(HttpStatus.NOT_FOUND, ErrorCode.NotFound, 'Commitment not found');
    }

    return this.toDetailDto(commitment, actor.userId, tServer);
  }

  async update(
    actor: AuthUser,
    id: string,
    input: UpdateCommitmentDto,
    requestId?: string,
  ): Promise<CommitmentDetailDto> {
    if (input.inviteeEmails && input.inviteeEmails.includes(actor.email)) {
      throw domainError(
        HttpStatus.BAD_REQUEST,
        ErrorCode.ValidationError,
        'You cannot invite your own email address',
      );
    }

    const { body, replayed } = await this.idempotency.execute({
      actorId: actor.userId,
      requestId,
      command: 'update_commitment',
      payload: { id, ...input },
      onReplayCheck: async (tx) => {
        const current = await tx.commitment.findUnique({ where: { id } });
        if (!current || current.creatorId !== actor.userId) {
          throw domainError(HttpStatus.FORBIDDEN, ErrorCode.Forbidden, 'Not permitted to access this commitment');
        }
      },
      handler: async (tx) => {
        await this.prisma.lockCommitment(tx, id);
        const tServer = new Date();
        const existing = await this.loadCommitment(tx, id);
        if (!existing) {
          throw domainError(HttpStatus.NOT_FOUND, ErrorCode.NotFound, 'Commitment not found');
        }
        if (existing.creatorId !== actor.userId) {
          throw domainError(HttpStatus.FORBIDDEN, ErrorCode.Forbidden, 'Only the creator can edit this commitment');
        }
        if (existing.cancelledAt !== null) {
          throw domainError(HttpStatus.CONFLICT, ErrorCode.SessionCancelled, 'Cancelled commitment cannot be edited');
        }
        if (!isBeforeModifyCutoff(existing.startsAt, existing.cancelledAt, tServer)) {
          throw domainError(
            HttpStatus.CONFLICT,
            ErrorCode.WindowClosed,
            'Commitments cannot be edited once check-in opens (5 minutes before start)',
          );
        }
        if (existing.version !== input.version) {
          throw domainError(
            HttpStatus.CONFLICT,
            ErrorCode.VersionConflict,
            'Commitment was modified concurrently; refetch and retry with the latest version',
          );
        }

        const nextStartsAt = input.startsAt ? new Date(input.startsAt) : existing.startsAt;
        const nextEndsAt = input.endsAt ? new Date(input.endsAt) : existing.endsAt;
        if (nextEndsAt.getTime() <= nextStartsAt.getTime()) {
          throw domainError(
            HttpStatus.BAD_REQUEST,
            ErrorCode.ValidationError,
            'endsAt must be after startsAt',
          );
        }
        if (nextStartsAt.getTime() <= tServer.getTime()) {
          throw domainError(
            HttpStatus.BAD_REQUEST,
            ErrorCode.ValidationError,
            'startsAt must be in the future',
          );
        }

        const timeChanged =
          nextStartsAt.getTime() !== existing.startsAt.getTime() ||
          nextEndsAt.getTime() !== existing.endsAt.getTime();

        const nextPurpose = input.purpose ?? existing.purpose;
        const nextTimezone = input.displayTimezone ?? existing.displayTimezone;
        const nextColor = input.color !== undefined ? input.color : existing.color;

        const creatorUser = await tx.user.findUnique({ where: { id: actor.userId } });
        const inviterLabel = creatorUser?.displayName || actor.email;

        let inviteUrlForMail = '';
        if (existing.inviteLink?.encryptedToken) {
          inviteUrlForMail = this.tokenCrypto.buildInviteUrl(
            this.tokenCrypto.decryptInviteToken(existing.inviteLink.encryptedToken),
          );
        } else if (existing.inviteLink && input.inviteeEmails?.some((email) =>
          !existing.invitations.some((inv) => inv.revokedAt === null && inv.targetEmail === email),
        )) {
          const rawToken = this.tokenCrypto.generateInviteToken();
          await tx.inviteLink.update({
            where: { commitmentId: id },
            data: {
              tokenHash: this.tokenCrypto.sha256Hex(rawToken),
              encryptedToken: this.tokenCrypto.encryptInviteToken(rawToken),
            },
          });
          inviteUrlForMail = this.tokenCrypto.buildInviteUrl(rawToken);
        }

        await tx.commitment.update({
          where: { id },
          data: {
            purpose: nextPurpose,
            startsAt: nextStartsAt,
            endsAt: nextEndsAt,
            displayTimezone: nextTimezone,
            color: nextColor,
            version: { increment: 1 },
            scheduleChangedAt: timeChanged ? tServer : existing.scheduleChangedAt,
          },
        });

        const activeInvitations = existing.invitations.filter((inv) => inv.revokedAt === null);
        const newInviteEmails: string[] = [];

        if (input.inviteeEmails) {
          const desiredSet = new Set(input.inviteeEmails);
          const currentByEmail = new Map(activeInvitations.map((inv) => [inv.targetEmail, inv]));

          for (const inv of activeInvitations) {
            if (!desiredSet.has(inv.targetEmail)) {
              await tx.invitation.update({
                where: { id: inv.id },
                data: { revokedAt: tServer },
              });
              await tx.membership.update({
                where: { id: inv.membershipId },
                data: {
                  userId: null,
                  response: 'declined',
                  respondedAt: tServer,
                },
              });
            }
          }

          for (const email of input.inviteeEmails) {
            if (!currentByEmail.has(email)) {
              const membership = await tx.membership.create({
                data: {
                  commitmentId: id,
                  role: 'invitee',
                  response: 'pending',
                },
              });
              await tx.invitation.create({
                data: {
                  commitmentId: id,
                  membershipId: membership.id,
                  targetEmail: email,
                  emailSentAt: tServer,
                  expiresAt: nextStartsAt,
                },
              });
              newInviteEmails.push(email);
            }
          }
        }

        const notifyStartsAt = nextStartsAt.toISOString();
        const notifyEndsAt = nextEndsAt.toISOString();

        for (const email of newInviteEmails) {
          await this.mailOutbox.enqueue(tx, {
            to: email,
            subject: `LockIn study invite from ${inviterLabel}`,
            text: `${inviterLabel} invited you to "${nextPurpose}" (${notifyStartsAt} - ${notifyEndsAt}, ${nextTimezone}). Open link in LockIn: ${inviteUrlForMail}`,
          });
        }

        if (timeChanged) {
          await tx.invitation.updateMany({
            where: {
              commitmentId: id,
              revokedAt: null,
              membership: { response: 'pending' },
            },
            data: { expiresAt: nextStartsAt },
          });

          const updatedActive = await tx.invitation.findMany({
            where: {
              commitmentId: id,
              revokedAt: null,
              membership: { response: { in: ['accepted', 'pending'] } },
            },
          });
          const newlyAdded = new Set(newInviteEmails);
          for (const inv of updatedActive) {
            if (!newlyAdded.has(inv.targetEmail)) {
              await this.mailOutbox.enqueue(tx, {
                to: inv.targetEmail,
                subject: `LockIn session time updated: ${nextPurpose}`,
                text: `${inviterLabel} updated the schedule for "${nextPurpose}" to ${notifyStartsAt} - ${notifyEndsAt} (${nextTimezone}).`,
              });
            }
          }
        }

        const refreshed = await this.loadCommitment(tx, id);
        return this.toDetailDto(refreshed, actor.userId, tServer) as unknown as Prisma.InputJsonValue;
      },
    });

    if (!replayed) {
      await this.mailOutbox.dispatchAfterCommit();
    }

    return body as unknown as CommitmentDetailDto;
  }

  async cancel(
    actor: AuthUser,
    id: string,
    requestId?: string,
  ): Promise<CommitmentDetailDto> {
    const { body } = await this.idempotency.execute({
      actorId: actor.userId,
      requestId,
      command: 'cancel_commitment',
      payload: { id },
      onReplayCheck: async (tx) => {
        const current = await tx.commitment.findUnique({ where: { id } });
        if (!current || current.creatorId !== actor.userId) {
          throw domainError(HttpStatus.FORBIDDEN, ErrorCode.Forbidden, 'Not permitted to access this commitment');
        }
      },
      handler: async (tx) => {
        await this.prisma.lockCommitment(tx, id);
        const tServer = new Date();
        const existing = await this.loadCommitment(tx, id);
        if (!existing) {
          throw domainError(HttpStatus.NOT_FOUND, ErrorCode.NotFound, 'Commitment not found');
        }
        if (existing.creatorId !== actor.userId) {
          throw domainError(HttpStatus.FORBIDDEN, ErrorCode.Forbidden, 'Only the creator can cancel this commitment');
        }
        if (existing.cancelledAt !== null) {
          throw domainError(HttpStatus.CONFLICT, ErrorCode.SessionCancelled, 'Commitment is already cancelled');
        }
        if (!isBeforeModifyCutoff(existing.startsAt, existing.cancelledAt, tServer)) {
          throw domainError(
            HttpStatus.CONFLICT,
            ErrorCode.WindowClosed,
            'Commitments cannot be cancelled once check-in opens (5 minutes before start)',
          );
        }

        await tx.commitment.update({
          where: { id },
          data: {
            cancelledAt: tServer,
            version: { increment: 1 },
          },
        });
        await tx.inviteLink.updateMany({
          where: { commitmentId: id, revokedAt: null },
          data: { revokedAt: tServer },
        });
        await tx.invitation.updateMany({
          where: { commitmentId: id, revokedAt: null },
          data: { revokedAt: tServer },
        });

        const refreshed = await this.loadCommitment(tx, id);
        return this.toDetailDto(refreshed, actor.userId, tServer) as unknown as Prisma.InputJsonValue;
      },
    });

    return body as unknown as CommitmentDetailDto;
  }

  async withdrawAfterChange(
    actor: AuthUser,
    id: string,
    requestId?: string,
  ): Promise<{ commitmentId: string; response: 'declined'; respondedAt: string }> {
    const { body } = await this.idempotency.execute({
      actorId: actor.userId,
      requestId,
      command: 'withdraw_after_change',
      payload: { id },
      onReplayCheck: async (tx) => {
        const commitment = await tx.commitment.findUnique({ where: { id } });
        if (!commitment) {
          throw domainError(HttpStatus.NOT_FOUND, ErrorCode.NotFound, 'Commitment not found');
        }
        const membership = await tx.membership.findFirst({
          where: { commitmentId: id, userId: actor.userId, role: 'invitee' },
        });
        if (!membership) {
          throw domainError(
            HttpStatus.FORBIDDEN,
            ErrorCode.Forbidden,
            'Only invited participants can access this commitment withdrawal',
          );
        }
      },
      handler: async (tx) => {
        await this.prisma.lockCommitment(tx, id);
        const tServer = new Date();
        const commitment = await tx.commitment.findUnique({ where: { id } });
        if (!commitment) {
          throw domainError(HttpStatus.NOT_FOUND, ErrorCode.NotFound, 'Commitment not found');
        }
        if (commitment.cancelledAt !== null) {
          throw domainError(HttpStatus.CONFLICT, ErrorCode.SessionCancelled, 'Commitment has been cancelled');
        }
        if (commitment.scheduleChangedAt === null) {
          throw domainError(
            HttpStatus.CONFLICT,
            ErrorCode.WindowClosed,
            'Withdrawal is only available after the session schedule has changed',
          );
        }
        if (tServer.getTime() >= commitment.startsAt.getTime()) {
          throw domainError(
            HttpStatus.CONFLICT,
            ErrorCode.WindowClosed,
            'Cannot withdraw once the session has started',
          );
        }

        const membership = await tx.membership.findFirst({
          where: {
            commitmentId: id,
            userId: actor.userId,
            role: 'invitee',
            response: 'accepted',
          },
        });
        if (!membership) {
          throw domainError(
            HttpStatus.FORBIDDEN,
            ErrorCode.Forbidden,
            'Only accepted invitees can withdraw from a commitment',
          );
        }

        await tx.membership.update({
          where: { id: membership.id },
          data: {
            response: 'declined',
            respondedAt: tServer,
          },
        });

        return {
          commitmentId: id,
          response: 'declined',
          respondedAt: tServer.toISOString(),
        };
      },
    });

    return body as { commitmentId: string; response: 'declined'; respondedAt: string };
  }

  async getSchedule(actor: AuthUser, query: ScheduleQueryDto): Promise<ScheduleResponseDto> {
    const tServer = new Date();
    const limit = query.limit ?? 50;
    const direction: Prisma.SortOrder = query.scope === 'history' ? 'desc' : 'asc';

    const actorMembershipCondition: Prisma.MembershipWhereInput = {
      userId: actor.userId,
      OR: [{ role: 'creator' }, { response: 'accepted' }],
    };

    const andConditions: Prisma.CommitmentWhereInput[] = [];

    if (query.scope === 'upcoming') {
      andConditions.push({ cancelledAt: null, endsAt: { gt: tServer } });
    } else if (query.scope === 'history') {
      andConditions.push({
        OR: [{ cancelledAt: { not: null } }, { endsAt: { lte: tServer } }],
      });
    }

    if (query.status === 'cancelled') {
      andConditions.push({ cancelledAt: { not: null } });
    } else if (query.status === 'scheduled') {
      andConditions.push({ cancelledAt: null, startsAt: { gt: tServer } });
    } else if (query.status === 'active') {
      andConditions.push({
        cancelledAt: null,
        startsAt: { lte: tServer },
        endsAt: { gt: tServer },
      });
    } else if (query.status === 'ended') {
      andConditions.push({ cancelledAt: null, endsAt: { lte: tServer } });
    }

    if (query.filter === 'completed') {
      actorMembershipCondition.outcome = { is: { value: 'completed' } };
    } else if (query.filter === 'left_early') {
      actorMembershipCondition.outcome = { is: { value: 'left_early' } };
    } else if (query.filter === 'unconfirmed') {
      andConditions.push({ cancelledAt: null, endsAt: { lte: tServer } });
      actorMembershipCondition.outcome = { is: null };
    } else if (query.filter === 'not_confirmed') {
      andConditions.push({ cancelledAt: null, endsAt: { lte: tServer } });
      actorMembershipCondition.checkIn = { is: null };
    }

    const where: Prisma.CommitmentWhereInput = {
      memberships: { some: actorMembershipCondition },
      ...(query.q ? { purpose: { contains: query.q, mode: 'insensitive' as const } } : {}),
      ...(andConditions.length > 0 ? { AND: andConditions } : {}),
    };

    const rows = await this.prisma.commitment.findMany({
      where,
      select: {
        id: true,
        creatorId: true,
        purpose: true,
        startsAt: true,
        endsAt: true,
        displayTimezone: true,
        color: true,
        version: true,
        scheduleChangedAt: true,
        cancelledAt: true,
        memberships: {
          where: { userId: actor.userId },
          select: {
            role: true,
            checkIn: { select: { confirmedAt: true, classification: true } },
            outcome: { select: { value: true, reportedAt: true } },
          },
        },
        _count: {
          select: {
            memberships: { where: { response: 'accepted' } },
          },
        },
      },
      orderBy: [{ startsAt: direction }, { id: direction }],
      take: limit + 1,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
    });

    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const nextCursor = hasMore ? pageRows[pageRows.length - 1].id : null;

    const items: ScheduleItemDto[] = pageRows.map((c) => {
      const effectiveStatus = computeEffectiveStatus(c.startsAt, c.endsAt, c.cancelledAt, tServer);
      const mine = c.memberships[0];
      const myCheckIn = mine?.checkIn
        ? {
            confirmedAt: mine.checkIn.confirmedAt.toISOString(),
            classification: mine.checkIn.classification,
          }
        : null;
      const myOutcome = mine?.outcome
        ? {
            value: mine.outcome.value,
            reportedAt: mine.outcome.reportedAt.toISOString(),
          }
        : null;

      const attendanceState: ScheduleItemDto['attendanceState'] = myCheckIn
        ? 'confirmed'
        : effectiveStatus === 'ended'
          ? 'not_confirmed'
          : 'pending';

      const outcomeState: ScheduleItemDto['outcomeState'] = myOutcome
        ? myOutcome.value
        : effectiveStatus === 'ended'
          ? 'unconfirmed'
          : 'pending';

      const acceptedCount = effectiveStatus === 'cancelled' ? null : c._count.memberships;

      return {
        id: c.id,
        creatorId: c.creatorId,
        purpose: c.purpose,
        startsAt: c.startsAt.toISOString(),
        endsAt: c.endsAt.toISOString(),
        displayTimezone: c.displayTimezone,
        color: c.color,
        version: c.version,
        effectiveStatus,
        scheduleChangedAt: c.scheduleChangedAt ? c.scheduleChangedAt.toISOString() : null,
        cancelledAt: c.cancelledAt ? c.cancelledAt.toISOString() : null,
        myRole: mine.role,
        acceptedCount,
        myCheckIn,
        myOutcome,
        attendanceState,
        outcomeState,
      };
    });

    return {
      serverNow: tServer.toISOString(),
      items,
      nextCursor,
    };
  }

  private async loadCommitment(
    tx: Prisma.TransactionClient,
    id: string,
  ): Promise<CommitmentWithRelations> {
    const found = await tx.commitment.findUnique({
      where: { id },
      include: {
        memberships: {
          include: { user: true, checkIn: true, outcome: true },
          orderBy: { createdAt: 'asc' },
        },
        invitations: {
          include: { membership: true },
          orderBy: { createdAt: 'asc' },
        },
        inviteLink: true,
      },
    });
    if (!found) {
      throw domainError(HttpStatus.NOT_FOUND, ErrorCode.NotFound, 'Commitment not found');
    }
    return found;
  }

  toDetailDto(
    commitment: CommitmentWithRelations,
    viewerUserId: string,
    tServer: Date,
  ): CommitmentDetailDto {
    const isCreator = commitment.creatorId === viewerUserId;
    const effectiveStatus = computeEffectiveStatus(
      commitment.startsAt,
      commitment.endsAt,
      commitment.cancelledAt,
      tServer,
    );

    const roster: RosterMemberDto[] = commitment.memberships
      .filter((m) => m.userId !== null && (m.role === 'creator' || m.response === 'accepted'))
      .map((m) => ({
        membershipId: m.id,
        userId: m.userId!,
        displayName: m.user?.displayName ?? null,
        role: m.role,
        respondedAt: m.respondedAt ? m.respondedAt.toISOString() : null,
        checkIn: m.checkIn
          ? {
              confirmedAt: m.checkIn.confirmedAt.toISOString(),
              classification: m.checkIn.classification,
            }
          : null,
        outcome: m.outcome
          ? {
              value: m.outcome.value,
              reportedAt: m.outcome.reportedAt.toISOString(),
            }
          : null,
      }));

    let invitations: CreatorInvitationSummaryDto[] | undefined;
    let inviteUrl: string | null | undefined;

    if (isCreator) {
      invitations = commitment.invitations.map((inv) => {
        let invStatus: CreatorInvitationSummaryDto['effectiveStatus'];
        if (inv.revokedAt !== null) {
          invStatus = 'revoked';
        } else if (inv.membership.response === 'accepted') {
          invStatus = 'accepted';
        } else if (inv.membership.response === 'declined') {
          invStatus = 'declined';
        } else if (tServer.getTime() >= inv.expiresAt.getTime()) {
          invStatus = 'expired';
        } else {
          invStatus = 'pending';
        }

        return {
          id: inv.id,
          membershipId: inv.membershipId,
          targetEmail: inv.targetEmail,
          effectiveStatus: invStatus,
          emailSentAt: inv.emailSentAt ? inv.emailSentAt.toISOString() : null,
          lastResentAt: inv.lastResentAt ? inv.lastResentAt.toISOString() : null,
          expiresAt: inv.expiresAt.toISOString(),
        };
      });

      inviteUrl =
        commitment.inviteLink?.encryptedToken &&
        commitment.inviteLink.revokedAt === null &&
        commitment.cancelledAt === null
          ? this.tokenCrypto.buildInviteUrl(
              this.tokenCrypto.decryptInviteToken(commitment.inviteLink.encryptedToken),
            )
          : null;
    }

    return {
      id: commitment.id,
      creatorId: commitment.creatorId,
      purpose: commitment.purpose,
      startsAt: commitment.startsAt.toISOString(),
      endsAt: commitment.endsAt.toISOString(),
      displayTimezone: commitment.displayTimezone,
      color: commitment.color,
      version: commitment.version,
      effectiveStatus,
      scheduleChangedAt: commitment.scheduleChangedAt
        ? commitment.scheduleChangedAt.toISOString()
        : null,
      cancelledAt: commitment.cancelledAt ? commitment.cancelledAt.toISOString() : null,
      createdAt: commitment.createdAt.toISOString(),
      serverNow: tServer.toISOString(),
      myRole: isCreator ? 'creator' : 'invitee',
      roster,
      ...(isCreator ? { invitations, inviteUrl } : {}),
    };
  }
}
