import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuthUser } from '../auth/auth.types';
import { lockCommitment } from '../common/commitment-lock';
import { domainError, ErrorCode } from '../common/error-codes';
import { IdempotencyService } from '../common/idempotency.service';
import { TokenCryptoService } from '../common/token-crypto.service';
import { MailOutboxService } from '../mail/mail-outbox.service';
import { MailTemplateService } from '../mail/mail-template.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  InvitationPreviewDto,
  PendingInvitationsDto,
  ResendInvitationResponseDto,
  RespondInvitationResponseDto,
} from './dto/invitation.dto';

const unavailable = () =>
  domainError(HttpStatus.NOT_FOUND, ErrorCode.InviteUnavailable, 'Invitation unavailable');
const cooldownMs = 60_000;

@Injectable()
export class InvitationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly commands: IdempotencyService,
    private readonly mailOutbox: MailOutboxService,
    private readonly mailTemplates: MailTemplateService,
    private readonly tokenCrypto: TokenCryptoService,
  ) {}

  async listPending(actor: AuthUser): Promise<PendingInvitationsDto> {
    const now = new Date();
    const slots = await this.prisma.invitation.findMany({
      where: {
        targetEmail: actor.email,
        revokedAt: null,
        expiresAt: { gt: now },
        membership: { response: 'pending' },
        commitment: { cancelledAt: null, startsAt: { gt: now }, inviteLink: { revokedAt: null } },
      },
      orderBy: [{ commitment: { startsAt: 'asc' } }, { id: 'asc' }],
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
    return {
      serverNow: now.toISOString(),
      items: slots.map(({ id, expiresAt, commitment }) => ({
        id,
        inviterName: commitment.creator.displayName ?? 'LockIn member',
        purpose: commitment.purpose,
        startsAt: commitment.startsAt.toISOString(),
        endsAt: commitment.endsAt.toISOString(),
        displayTimezone: commitment.displayTimezone,
        expiresAt: expiresAt.toISOString(),
        status: 'pending' as const,
      })),
    };
  }

  private async lookup(db: Prisma.TransactionClient, hash: string, email: string, now: Date) {
    const slot = await db.invitation.findFirst({
      where: {
        targetEmail: email,
        revokedAt: null,
        expiresAt: { gt: now },
        membership: { response: 'pending' },
        commitment: {
          cancelledAt: null,
          startsAt: { gt: now },
          inviteLink: { tokenHash: hash, revokedAt: null },
        },
      },
      include: { commitment: { include: { creator: { select: { displayName: true } } } } },
    });
    if (!slot) throw unavailable();
    return slot;
  }

  async preview(actor: AuthUser, token: string): Promise<InvitationPreviewDto> {
    const { commitment: c } = await this.lookup(
      this.prisma,
      this.tokenCrypto.sha256Hex(token),
      actor.email,
      new Date(),
    );
    return {
      inviterName: c.creator.displayName ?? 'LockIn member',
      purpose: c.purpose,
      startsAt: c.startsAt.toISOString(),
      endsAt: c.endsAt.toISOString(),
      displayTimezone: c.displayTimezone,
      policy: { respondBefore: c.startsAt.toISOString() },
    };
  }

  async respond(
    actor: AuthUser,
    token: string,
    action: 'accept' | 'decline',
    requestId?: string,
  ): Promise<RespondInvitationResponseDto> {
    const hash = this.tokenCrypto.sha256Hex(token);
    const { body } = await this.commands.execute({
      actorId: actor.userId,
      requestId,
      command: 'respond_invitation',
      payload: { hash, action },
      onReplayCheck: async (tx) => {
        const link = await tx.inviteLink.findUnique({
          where: { tokenHash: hash },
          include: { commitment: true },
        });
        if (!link || link.revokedAt !== null || link.commitment.cancelledAt !== null) {
          throw unavailable();
        }
        const slot = await tx.invitation.findFirst({
          where: {
            commitmentId: link.commitmentId,
            targetEmail: actor.email,
            revokedAt: null,
            membership: { userId: actor.userId },
          },
        });
        if (!slot) {
          throw unavailable();
        }
      },
      handler: async (tx) => {
        const link = await tx.inviteLink.findUnique({ where: { tokenHash: hash } });
        if (!link) throw unavailable();
        await lockCommitment(tx, link.commitmentId);
        const now = new Date();
        const slot = await this.lookup(tx, hash, actor.email, now);
        const response = action === 'accept' ? 'accepted' : 'declined';
        await tx.membership.update({
          where: { id: slot.membershipId },
          data: { response, userId: actor.userId, respondedAt: now },
        });
        return { commitmentId: slot.commitmentId, response, respondedAt: now.toISOString() };
      },
    });
    return body as RespondInvitationResponseDto;
  }

  async resend(
    actor: AuthUser,
    id: string,
    invitationId: string,
  ): Promise<ResendInvitationResponseDto> {
    const outboxId = await this.prisma.$transaction(async (tx) => {
      await lockCommitment(tx, id);
      const now = new Date();
      const slot = await tx.invitation.findFirst({
        where: {
          id: invitationId,
          commitmentId: id,
          expiresAt: { gt: now },
          revokedAt: null,
          membership: { response: 'pending' },
          commitment: {
            creatorId: actor.userId,
            cancelledAt: null,
            startsAt: { gt: now },
            inviteLink: { revokedAt: null, encryptedToken: { not: null } },
          },
        },
        include: { commitment: { include: { inviteLink: true } } },
      });
      const encrypted = slot?.commitment.inviteLink?.encryptedToken;
      if (!slot || !encrypted) throw unavailable();
      const last = slot.lastResentAt ?? slot.emailSentAt;
      if (last && now.getTime() - last.getTime() < cooldownMs) {
        throw domainError(
          HttpStatus.CONFLICT,
          ErrorCode.CooldownActive,
          'Please wait before resending',
        );
      }
      const url = this.tokenCrypto.buildInviteUrl(this.tokenCrypto.decryptInviteToken(encrypted));
      await tx.invitation.update({ where: { id: invitationId }, data: { lastResentAt: now } });
      return this.mailOutbox.enqueue(tx, this.mailTemplates.inviteReminder(slot.targetEmail, url));
    });
    await this.mailOutbox.dispatchAfterCommit([outboxId]);
    return { sent: true };
  }
}
