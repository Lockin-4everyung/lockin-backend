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

  findDetailById(
    id: string,
    tx: Prisma.TransactionClient = this.prisma,
  ): Promise<CommitmentWithRelations | null> {
    return tx.commitment.findUnique({
      where: { id },
      include: COMMITMENT_DETAIL_INCLUDE,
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
