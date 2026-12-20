import { Injectable } from '@nestjs/common';
import { computeEffectiveStatus } from '../common/time';
import { TokenCryptoService } from '../common/token-crypto.service';
import { CommitmentWithRelations, ScheduleRow } from './commitments.repository';
import {
  CommitmentDetailDto,
  CreatorInvitationSummaryDto,
  RosterMemberDto,
  ScheduleItemDto,
} from './dto/commitment.dto';

@Injectable()
export class CommitmentsMapper {
  constructor(private readonly tokenCrypto: TokenCryptoService) {}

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

  toScheduleItemDto(row: ScheduleRow, tServer: Date): ScheduleItemDto {
    const effectiveStatus = computeEffectiveStatus(
      row.startsAt,
      row.endsAt,
      row.cancelledAt,
      tServer,
    );
    const mine = row.memberships[0];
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

    return {
      id: row.id,
      creatorId: row.creatorId,
      creatorName: row.creator.displayName,
      purpose: row.purpose,
      startsAt: row.startsAt.toISOString(),
      endsAt: row.endsAt.toISOString(),
      displayTimezone: row.displayTimezone,
      color: row.color,
      version: row.version,
      effectiveStatus,
      scheduleChangedAt: row.scheduleChangedAt ? row.scheduleChangedAt.toISOString() : null,
      cancelledAt: row.cancelledAt ? row.cancelledAt.toISOString() : null,
      myRole: mine?.role ?? 'invitee',
      acceptedCount: effectiveStatus === 'cancelled' ? null : row._count.memberships,
      myCheckIn,
      myOutcome,
      attendanceState,
      outcomeState,
    };
  }
}
