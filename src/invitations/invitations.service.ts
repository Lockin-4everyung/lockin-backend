import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuthUser } from '../auth/auth.types';
import { lockCommitment } from '../common/commitment-lock';
import { domainError, ErrorCode } from '../common/error-codes';
import { IdempotencyService } from '../common/idempotency.service';
import { TokenCryptoService } from '../common/token-crypto.service';
import { MailOutboxService } from '../mail/mail-outbox.service';
import { MailTemplateService } from '../mail/mail-template.service';
import {
  InvitationPreviewDto,
  PendingInvitationsDto,
  ResendInvitationResponseDto,
  RespondInvitationResponseDto,
} from './dto/invitation.dto';
import { InvitationsRepository } from './invitations.repository';

const unavailable = () =>
  domainError(HttpStatus.NOT_FOUND, ErrorCode.InviteUnavailable, 'Invitation unavailable');
const cooldownMs = 60_000;

@Injectable()
export class InvitationsService {
  constructor(
    private readonly repository: InvitationsRepository,
    private readonly commands: IdempotencyService,
    private readonly mailOutbox: MailOutboxService,
    private readonly mailTemplates: MailTemplateService,
    private readonly tokenCrypto: TokenCryptoService,
  ) {}

  async listPending(actor: AuthUser): Promise<PendingInvitationsDto> {
    const now = new Date();
    const slots = await this.repository.findPendingForEmail(actor.email, now);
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

  private async lookup(hash: string, email: string, now: Date, db?: Prisma.TransactionClient) {
    const slot = await this.repository.findActiveByTokenHash(hash, email, now, db);
    if (!slot) throw unavailable();
    return slot;
  }

  async preview(actor: AuthUser, token: string): Promise<InvitationPreviewDto> {
    const { commitment: c } = await this.lookup(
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
        const link = await this.repository.findInviteLinkByHash(tx, hash, true);
        const commitment =
          link && 'commitment' in link ? (link.commitment as { cancelledAt: Date | null }) : null;
        if (!link || link.revokedAt !== null || !commitment || commitment.cancelledAt !== null) {
          throw unavailable();
        }
        const slot = await this.repository.findInvitationForReplay(
          tx,
          link.commitmentId,
          actor.email,
          actor.userId,
        );
        if (!slot) {
          throw unavailable();
        }
      },
      handler: async (tx) => {
        const link = await this.repository.findInviteLinkByHash(tx, hash);
        if (!link) throw unavailable();
        await lockCommitment(tx, link.commitmentId);
        const now = new Date();
        const slot = await this.lookup(hash, actor.email, now, tx);
        const response = action === 'accept' ? 'accepted' : 'declined';
        await this.repository.updateMembershipResponse(tx, slot.membershipId, {
          response,
          userId: actor.userId,
          respondedAt: now,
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
    requestId?: string,
  ): Promise<ResendInvitationResponseDto> {
    let enqueuedOutboxId: string | null = null;

    const { body, replayed } = await this.commands.execute({
      actorId: actor.userId,
      requestId,
      command: 'resend_invitation',
      payload: { id, invitationId },
      onReplayCheck: async (tx) => {
        const commitment = await this.repository.findCommitmentCreator(tx, id);
        if (
          !commitment ||
          commitment.creatorId !== actor.userId ||
          commitment.cancelledAt !== null
        ) {
          throw unavailable();
        }
      },
      handler: async (tx) => {
        await lockCommitment(tx, id);
        const now = new Date();
        const slot = await this.repository.findResendableSlot(tx, {
          commitmentId: id,
          invitationId,
          creatorId: actor.userId,
          now,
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
        await this.repository.markResent(tx, invitationId, now);
        enqueuedOutboxId = await this.mailOutbox.enqueue(
          tx,
          this.mailTemplates.inviteReminder(slot.targetEmail, url),
        );
        return { sent: true as const };
      },
    });

    if (!replayed && enqueuedOutboxId) {
      await this.mailOutbox.dispatchAfterCommit([enqueuedOutboxId]);
    }

    return body as ResendInvitationResponseDto;
  }
}
