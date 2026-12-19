import { Injectable } from '@nestjs/common';
import {
  CheckIn,
  CheckInClassification,
  Commitment,
  Invitation,
  InviteLink,
  Membership,
  MembershipRole,
  Outcome,
  OutcomeValue,
  Prisma,
  User,
} from '@prisma/client';
import { lockCommitment } from '../common/commitment-lock';
import { PrismaService } from '../prisma/prisma.service';

export type CommitmentWithRelations = Commitment & {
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

export interface ScheduleRow {
  id: string;
  creatorId: string;
  purpose: string;
  startsAt: Date;
  endsAt: Date;
  displayTimezone: string;
  color: string | null;
  version: number;
  scheduleChangedAt: Date | null;
  cancelledAt: Date | null;
  creator: { displayName: string | null };
  memberships: Array<{
    role: MembershipRole;
    checkIn: { confirmedAt: Date; classification: CheckInClassification } | null;
    outcome: { value: OutcomeValue; reportedAt: Date } | null;
  }>;
  _count: {
    memberships: number;
  };
}

const COMMITMENT_DETAIL_INCLUDE = {
  memberships: {
    include: { user: true, checkIn: true, outcome: true },
    orderBy: { createdAt: 'asc' as const },
  },
  invitations: {
    include: { membership: true },
    orderBy: { createdAt: 'asc' as const },
  },
  inviteLink: true,
};

@Injectable()
export class CommitmentsRepository {
  constructor(private readonly prisma: PrismaService) {}

  lockForUpdate(tx: Prisma.TransactionClient, id: string): Promise<void> {
    return lockCommitment(tx, id);
  }

  findById(id: string, tx: Prisma.TransactionClient = this.prisma): Promise<Commitment | null> {
    return tx.commitment.findUnique({ where: { id } });
  }

  findDetailById(
    id: string,
    tx: Prisma.TransactionClient = this.prisma,
  ): Promise<CommitmentWithRelations | null> {
    return tx.commitment.findUnique({
      where: { id },
      include: COMMITMENT_DETAIL_INCLUDE,
    });
  }

  findDetailForActor(
    id: string,
    actorUserId: string,
    tx: Prisma.TransactionClient = this.prisma,
  ): Promise<CommitmentWithRelations | null> {
    return tx.commitment.findFirst({
      where: {
        id,
        memberships: {
          some: {
            userId: actorUserId,
            OR: [{ role: 'creator' }, { response: 'accepted' }],
          },
        },
      },
      include: COMMITMENT_DETAIL_INCLUDE,
    });
  }

  async findCreatorLabel(
    tx: Prisma.TransactionClient,
    userId: string,
    fallbackEmail: string,
  ): Promise<string> {
    const user = await tx.user.findUnique({ where: { id: userId }, select: { displayName: true } });
    return user?.displayName || fallbackEmail;
  }

  async createWithCreatorAndLink(
    tx: Prisma.TransactionClient,
    params: {
      creatorId: string;
      purpose: string;
      startsAt: Date;
      endsAt: Date;
      displayTimezone: string;
      color: string | null;
      tokenHash: string;
      encryptedToken: string;
      respondedAt: Date;
    },
  ): Promise<Commitment> {
    const created = await tx.commitment.create({
      data: {
        creatorId: params.creatorId,
        purpose: params.purpose,
        startsAt: params.startsAt,
        endsAt: params.endsAt,
        displayTimezone: params.displayTimezone,
        color: params.color,
        inviteLink: {
          create: {
            tokenHash: params.tokenHash,
            encryptedToken: params.encryptedToken,
          },
        },
      },
    });

    await tx.membership.create({
      data: {
        commitmentId: created.id,
        userId: params.creatorId,
        role: 'creator',
        response: 'accepted',
        respondedAt: params.respondedAt,
      },
    });

    return created;
  }

  async createInviteeSlot(
    tx: Prisma.TransactionClient,
    params: { commitmentId: string; targetEmail: string; emailSentAt: Date; expiresAt: Date },
  ): Promise<void> {
    const membership = await tx.membership.create({
      data: {
        commitmentId: params.commitmentId,
        role: 'invitee',
        response: 'pending',
      },
    });
    await tx.invitation.create({
      data: {
        commitmentId: params.commitmentId,
        membershipId: membership.id,
        targetEmail: params.targetEmail,
        emailSentAt: params.emailSentAt,
        expiresAt: params.expiresAt,
      },
    });
  }

  async revokeInviteeSlot(
    tx: Prisma.TransactionClient,
    params: { invitationId: string; membershipId: string; now: Date },
  ): Promise<void> {
    await tx.invitation.update({
      where: { id: params.invitationId },
      data: { revokedAt: params.now },
    });
    await tx.membership.update({
      where: { id: params.membershipId },
      data: {
        userId: null,
        response: 'declined',
        respondedAt: params.now,
      },
    });
  }

  async rotateInviteLink(
    tx: Prisma.TransactionClient,
    commitmentId: string,
    tokenHash: string,
    encryptedToken: string,
  ): Promise<void> {
    await tx.inviteLink.update({
      where: { commitmentId },
      data: { tokenHash, encryptedToken },
    });
  }

  async updateDetails(
    tx: Prisma.TransactionClient,
    id: string,
    data: {
      purpose: string;
      startsAt: Date;
      endsAt: Date;
      displayTimezone: string;
      color: string | null;
      scheduleChangedAt: Date | null;
    },
  ): Promise<void> {
    await tx.commitment.update({
      where: { id },
      data: {
        ...data,
        version: { increment: 1 },
      },
    });
  }

  async syncPendingInvitationExpiry(
    tx: Prisma.TransactionClient,
    commitmentId: string,
    expiresAt: Date,
  ): Promise<void> {
    await tx.invitation.updateMany({
      where: {
        commitmentId,
        revokedAt: null,
        membership: { response: 'pending' },
      },
      data: { expiresAt },
    });
  }

  findActiveInvitations(
    tx: Prisma.TransactionClient,
    commitmentId: string,
  ): Promise<Array<{ targetEmail: string }>> {
    return tx.invitation.findMany({
      where: {
        commitmentId,
        revokedAt: null,
        membership: { response: { in: ['accepted', 'pending'] } },
      },
      select: { targetEmail: true },
    });
  }

  async markCancelled(tx: Prisma.TransactionClient, id: string, cancelledAt: Date): Promise<void> {
    await tx.commitment.update({
      where: { id },
      data: {
        cancelledAt,
        version: { increment: 1 },
      },
    });
    await tx.inviteLink.updateMany({
      where: { commitmentId: id, revokedAt: null },
      data: { revokedAt: cancelledAt },
    });
    await tx.invitation.updateMany({
      where: { commitmentId: id, revokedAt: null },
      data: { revokedAt: cancelledAt },
    });
  }

  findInviteeMembership(
    tx: Prisma.TransactionClient,
    commitmentId: string,
    userId: string,
    response?: 'accepted',
  ): Promise<Membership | null> {
    return tx.membership.findFirst({
      where: {
        commitmentId,
        userId,
        role: 'invitee',
        ...(response ? { response } : {}),
      },
    });
  }

  async declineMembership(
    tx: Prisma.TransactionClient,
    membershipId: string,
    respondedAt: Date,
  ): Promise<void> {
    await tx.membership.update({
      where: { id: membershipId },
      data: {
        response: 'declined',
        respondedAt,
      },
    });
  }

  findSchedulePage(params: {
    actorUserId: string;
    where: Prisma.CommitmentWhereInput;
    direction: Prisma.SortOrder;
    take: number;
    cursor?: string;
  }): Promise<ScheduleRow[]> {
    const { actorUserId, where, direction, take, cursor } = params;
    return this.prisma.commitment.findMany({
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
        creator: { select: { displayName: true } },
        memberships: {
          where: { userId: actorUserId },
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
      take,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
  }
}
