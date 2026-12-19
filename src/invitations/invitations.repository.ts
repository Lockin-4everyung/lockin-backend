import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

export const MAX_PENDING_INVITATIONS = 100;

/** Invitation slot the signed-in email may still answer: pending, unexpired, session not started. */
function activeSlotWhere(
  email: string,
  now: Date,
  inviteLink: Prisma.InviteLinkWhereInput,
): Prisma.InvitationWhereInput {
  return {
    targetEmail: email,
    revokedAt: null,
    expiresAt: { gt: now },
    membership: { response: 'pending' },
    commitment: { cancelledAt: null, startsAt: { gt: now }, inviteLink },
  };
}

const ACTIVE_SLOT_INCLUDE = {
  commitment: { include: { creator: { select: { displayName: true } } } },
} satisfies Prisma.InvitationInclude;

@Injectable()
export class InvitationsRepository {
  constructor(private readonly prisma: PrismaService) {}

  findPendingForEmail(email: string, now: Date, take: number = MAX_PENDING_INVITATIONS) {
    return this.prisma.invitation.findMany({
      where: {
        targetEmail: email,
        revokedAt: null,
        expiresAt: { gt: now },
        membership: { response: 'pending' },
        commitment: { cancelledAt: null, startsAt: { gt: now }, inviteLink: { revokedAt: null } },
      },
      orderBy: [{ commitment: { startsAt: 'asc' } }, { id: 'asc' }],
      take,
      select: {
        id: true,
        expiresAt: true,
        commitment: {
          select: {
            purpose: true,
            startsAt: true,
            endsAt: true,
            displayTimezone: true,
            creator: { select: { displayName: true } },
          },
        },
      },
    });
  }

  findActiveByTokenHash(
    hash: string,
    email: string,
    now: Date,
    db: Prisma.TransactionClient = this.prisma,
  ) {
    return db.invitation.findFirst({
      where: activeSlotWhere(email, now, { tokenHash: hash, revokedAt: null }),
      include: ACTIVE_SLOT_INCLUDE,
    });
  }

  findActiveByIdForEmail(
    invitationId: string,
    email: string,
    now: Date,
    db: Prisma.TransactionClient = this.prisma,
  ) {
    return db.invitation.findFirst({
      where: { id: invitationId, ...activeSlotWhere(email, now, { revokedAt: null }) },
      include: ACTIVE_SLOT_INCLUDE,
    });
  }

  findInvitationCommitmentId(tx: Prisma.TransactionClient, invitationId: string) {
    return tx.invitation.findUnique({
      where: { id: invitationId },
      select: { commitmentId: true },
    });
  }

  findInvitationByIdForReplay(
    tx: Prisma.TransactionClient,
    invitationId: string,
    targetEmail: string,
    userId: string,
  ) {
    return tx.invitation.findFirst({
      where: {
        id: invitationId,
        targetEmail,
        revokedAt: null,
        membership: { userId },
        commitment: { cancelledAt: null, inviteLink: { revokedAt: null } },
      },
    });
  }

  findInviteLinkByHash(tx: Prisma.TransactionClient, tokenHash: string, includeCommitment = false) {
    return tx.inviteLink.findUnique({
      where: { tokenHash },
      ...(includeCommitment ? { include: { commitment: true } } : {}),
    });
  }

  findInvitationForReplay(
    tx: Prisma.TransactionClient,
    commitmentId: string,
    targetEmail: string,
    userId: string,
  ) {
    return tx.invitation.findFirst({
      where: {
        commitmentId,
        targetEmail,
        revokedAt: null,
        membership: { userId },
      },
    });
  }

  updateMembershipResponse(
    tx: Prisma.TransactionClient,
    membershipId: string,
    data: { response: 'accepted' | 'declined'; userId: string; respondedAt: Date },
  ) {
    return tx.membership.update({
      where: { id: membershipId },
      data,
    });
  }

  findCommitmentCreator(tx: Prisma.TransactionClient, commitmentId: string) {
    return tx.commitment.findUnique({
      where: { id: commitmentId },
      select: { creatorId: true, cancelledAt: true },
    });
  }

  findResendableSlot(
    tx: Prisma.TransactionClient,
    params: { commitmentId: string; invitationId: string; creatorId: string; now: Date },
  ) {
    return tx.invitation.findFirst({
      where: {
        id: params.invitationId,
        commitmentId: params.commitmentId,
        expiresAt: { gt: params.now },
        revokedAt: null,
        membership: { response: 'pending' },
        commitment: {
          creatorId: params.creatorId,
          cancelledAt: null,
          startsAt: { gt: params.now },
          inviteLink: { revokedAt: null, encryptedToken: { not: null } },
        },
      },
      include: { commitment: { include: { inviteLink: true } } },
    });
  }

  markResent(tx: Prisma.TransactionClient, invitationId: string, now: Date) {
    return tx.invitation.update({
      where: { id: invitationId },
      data: { lastResentAt: now },
    });
  }
}
