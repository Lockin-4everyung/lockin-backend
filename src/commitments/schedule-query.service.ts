import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuthUser } from '../auth/auth.types';
import { CommitmentsMapper } from './commitments.mapper';
import { CommitmentsRepository } from './commitments.repository';
import { ScheduleResponseDto } from './dto/commitment.dto';
import { ScheduleQueryDto } from './dto/schedule-query.dto';

@Injectable()
export class ScheduleQueryService {
  constructor(
    private readonly repository: CommitmentsRepository,
    private readonly mapper: CommitmentsMapper,
  ) {}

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

    const rows = await this.repository.findSchedulePage({
      actorUserId: actor.userId,
      where,
      direction,
      take: limit + 1,
      cursor: query.cursor,
    });

    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const nextCursor = hasMore ? pageRows[pageRows.length - 1].id : null;

    return {
      serverNow: tServer.toISOString(),
      items: pageRows.map((row) => this.mapper.toScheduleItemDto(row, tServer)),
      nextCursor,
    };
  }
}
