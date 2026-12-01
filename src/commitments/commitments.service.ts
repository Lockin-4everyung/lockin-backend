import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuthUser } from '../auth/auth.types';
import { domainError, ErrorCode } from '../common/error-codes';
import { IdempotencyService } from '../common/idempotency.service';
import { isBeforeModifyCutoff } from '../common/time';
import { TokenCryptoService } from '../common/token-crypto.service';
import { MailOutboxService } from '../mail/mail-outbox.service';
import { MailTemplateService } from '../mail/mail-template.service';
import { PrismaService } from '../prisma/prisma.service';
import { CommitmentsMapper } from './commitments.mapper';
import { CommitmentsRepository, CommitmentWithRelations } from './commitments.repository';
import { CommitmentDetailDto, WithdrawResponseDto } from './dto/commitment.dto';
import { CreateCommitmentDto } from './dto/create-commitment.dto';
import { UpdateCommitmentDto } from './dto/update-commitment.dto';

@Injectable()
export class CommitmentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly repository: CommitmentsRepository,
    private readonly mapper: CommitmentsMapper,
    private readonly idempotency: IdempotencyService,
    private readonly mailOutbox: MailOutboxService,
    private readonly mailTemplates: MailTemplateService,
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

    const enqueuedMailIds: string[] = [];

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
          enqueuedMailIds.push(
            await this.mailOutbox.enqueue(
              tx,
              this.mailTemplates.studyInvite({
                to: email,
                inviterLabel,
                purpose: input.purpose,
                startsAt: input.startsAt,
                endsAt: input.endsAt,
                displayTimezone: input.displayTimezone,
                inviteUrl,
              }),
            ),
          );
        }

        const full = await this.requireCommitment(tx, created.id);
        return this.mapper.toDetailDto(full, actor.userId, tServer) as unknown as Prisma.InputJsonValue;
      },
    });

    if (!replayed && enqueuedMailIds.length > 0) {
      await this.mailOutbox.dispatchAfterCommit(enqueuedMailIds);
    }

    return body as unknown as CommitmentDetailDto;
  }

  async findOne(actor: AuthUser, id: string): Promise<CommitmentDetailDto> {
    const tServer = new Date();
    const commitment = await this.repository.findDetailById(id);

    if (!commitment) {
      throw domainError(HttpStatus.NOT_FOUND, ErrorCode.NotFound, 'Commitment not found');
    }

    const myMembership = commitment.memberships.find(
      (m) => m.userId === actor.userId && (m.role === 'creator' || m.response === 'accepted'),
    );
    if (!myMembership) {
      throw domainError(HttpStatus.NOT_FOUND, ErrorCode.NotFound, 'Commitment not found');
    }

    return this.mapper.toDetailDto(commitment, actor.userId, tServer);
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

    const enqueuedMailIds: string[] = [];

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
        const existing = await this.requireCommitment(tx, id);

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
        } else if (
          existing.inviteLink &&
          input.inviteeEmails?.some(
            (email) => !existing.invitations.some((inv) => inv.revokedAt === null && inv.targetEmail === email),
          )
        ) {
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
          enqueuedMailIds.push(
            await this.mailOutbox.enqueue(
              tx,
              this.mailTemplates.studyInvite({
                to: email,
                inviterLabel,
                purpose: nextPurpose,
                startsAt: notifyStartsAt,
                endsAt: notifyEndsAt,
                displayTimezone: nextTimezone,
                inviteUrl: inviteUrlForMail,
              }),
            ),
          );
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
              enqueuedMailIds.push(
                await this.mailOutbox.enqueue(
                  tx,
                  this.mailTemplates.scheduleUpdated({
                    to: inv.targetEmail,
                    inviterLabel,
                    purpose: nextPurpose,
                    startsAt: notifyStartsAt,
                    endsAt: notifyEndsAt,
                    displayTimezone: nextTimezone,
                  }),
                ),
              );
            }
          }
        }

        const refreshed = await this.requireCommitment(tx, id);
        return this.mapper.toDetailDto(refreshed, actor.userId, tServer) as unknown as Prisma.InputJsonValue;
      },
    });

    if (!replayed && enqueuedMailIds.length > 0) {
      await this.mailOutbox.dispatchAfterCommit(enqueuedMailIds);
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
        const existing = await this.requireCommitment(tx, id);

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

        const refreshed = await this.requireCommitment(tx, id);
        return this.mapper.toDetailDto(refreshed, actor.userId, tServer) as unknown as Prisma.InputJsonValue;
      },
    });

    return body as unknown as CommitmentDetailDto;
  }

  async withdrawAfterChange(
    actor: AuthUser,
    id: string,
    requestId?: string,
  ): Promise<WithdrawResponseDto> {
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

    return body as WithdrawResponseDto;
  }

  private async requireCommitment(
    tx: Prisma.TransactionClient,
    id: string,
  ): Promise<CommitmentWithRelations> {
    const found = await this.repository.findDetailById(id, tx);
    if (!found) {
      throw domainError(HttpStatus.NOT_FOUND, ErrorCode.NotFound, 'Commitment not found');
    }
    return found;
  }
}
