import { HttpStatus, Injectable } from '@nestjs/common';
import { OutcomeValue, Prisma } from '@prisma/client';
import { AuthUser } from '../auth/auth.types';
import { lockCommitment } from '../common/commitment-lock';
import { domainError, ErrorCode } from '../common/error-codes';
import { IdempotencyService } from '../common/idempotency.service';
import { classifyCheckInTime } from '../common/time';
import { CheckInSummaryDto, OutcomeSummaryDto } from './dto/participation.dto';

const notFound = () =>
  domainError(HttpStatus.NOT_FOUND, ErrorCode.NotFound, 'Commitment not found');
const windowClosed = (message: string) =>
  domainError(HttpStatus.CONFLICT, ErrorCode.WindowClosed, message);

@Injectable()
export class ParticipationService {
  constructor(private readonly commands: IdempotencyService) {}

  private async participant(tx: Prisma.TransactionClient, actor: AuthUser, id: string) {
    await lockCommitment(tx, id);
    const member = await tx.membership.findFirst({
      where: { commitmentId: id, userId: actor.userId, response: 'accepted' },
      include: { commitment: true, checkIn: true, outcome: true },
    });
    if (!member) throw notFound();
    if (member.commitment.cancelledAt) {
      throw domainError(
        HttpStatus.CONFLICT,
        ErrorCode.SessionCancelled,
        'Commitment has been cancelled',
      );
    }
    return member;
  }

  async checkIn(actor: AuthUser, id: string, requestId?: string): Promise<CheckInSummaryDto> {
    const { body } = await this.commands.execute({
      actorId: actor.userId,
      requestId,
      command: 'check_in',
      payload: { id },
      onReplayCheck: async (tx) => {
        await this.participant(tx, actor, id);
      },
      handler: async (tx) => {
        const member = await this.participant(tx, actor, id);
        const now = new Date();
        if (member.checkIn) {
          return {
            confirmedAt: member.checkIn.confirmedAt.toISOString(),
            classification: member.checkIn.classification,
          };
        }
        const classification = classifyCheckInTime(
          member.commitment.startsAt,
          member.commitment.endsAt,
          now,
        );
        if (!classification) {
          throw windowClosed('Check-in is allowed from five minutes before start until end');
        }
        const saved = await tx.checkIn.create({
          data: { membershipId: member.id, confirmedAt: now, classification },
        });
        return {
          confirmedAt: saved.confirmedAt.toISOString(),
          classification: saved.classification,
        };
      },
    });
    return body as CheckInSummaryDto;
  }

  async reportOutcome(
    actor: AuthUser,
    id: string,
    value: OutcomeValue,
    requestId?: string,
  ): Promise<OutcomeSummaryDto> {
    const { body } = await this.commands.execute({
      actorId: actor.userId,
      requestId,
      command: 'report_outcome',
      payload: { id, value },
      onReplayCheck: async (tx) => {
        await this.participant(tx, actor, id);
      },
      handler: async (tx) => {
        const member = await this.participant(tx, actor, id);
        const now = new Date();
        if (!member.checkIn) throw windowClosed('Check in before reporting an outcome');
        if (member.outcome) {
          if (member.outcome.value !== value) {
            throw domainError(
              HttpStatus.CONFLICT,
              ErrorCode.RequestConflict,
              'An outcome was already reported',
            );
          }
          return {
            value: member.outcome.value,
            reportedAt: member.outcome.reportedAt.toISOString(),
          };
        }
        const ended = now >= member.commitment.endsAt;
        if (value === 'completed' ? !ended : ended) {
          throw windowClosed('Report left early before end, or completed from end onward');
        }
        const saved = await tx.outcome.create({
          data: { membershipId: member.id, value, reportedAt: now },
        });
        return { value: saved.value, reportedAt: saved.reportedAt.toISOString() };
      },
    });
    return body as OutcomeSummaryDto;
  }
}
