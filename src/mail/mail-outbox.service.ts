import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AppConfigService } from '../config/app-config.service';
import { PrismaService } from '../prisma/prisma.service';
import { MailService, OutgoingMail } from './mail.service';

const MAX_OUTBOX_ATTEMPTS = 5;
const DEFAULT_POLL_INTERVAL_MS = 5_000;
// Lease (120s) safely exceeds worst-case sequential batch send time (5 * 15s SMTP socket timeout).
const CLAIM_LEASE_MS = 120_000;
const BATCH_SIZE = 5;
const BACKOFF_MS = [5_000, 20_000, 60_000, 300_000];

interface ClaimedOutboxRow {
  id: string;
  to: string;
  subject: string;
  text: string;
  html: string | null;
  attempts: number;
}

@Injectable()
export class MailOutboxService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MailOutboxService.name);
  private timer: NodeJS.Timeout | null = null;
  private inFlightFlush: Promise<number> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly mailService: MailService,
    private readonly config: AppConfigService,
  ) {}

  onModuleInit(): void {
    if (!this.config.isTest) {
      const pollIntervalMs = this.config.mailOutboxPollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
      this.timer = setInterval(() => {
        void this.flushPending();
      }, pollIntervalMs);
      this.timer.unref();
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.inFlightFlush) {
      await this.inFlightFlush;
    }
  }

  /**
   * Persists an outgoing email inside the caller's database transaction
   * (Transactional Outbox Pattern) and returns its outbox ID.
   */
  async enqueue(tx: Prisma.TransactionClient, mail: OutgoingMail): Promise<string> {
    const row = await tx.mailOutbox.create({
      data: {
        to: mail.to,
        subject: mail.subject,
        text: mail.text,
        html: mail.html ?? null,
      },
      select: { id: true },
    });
    return row.id;
  }

  /**
   * Triggers outbox delivery after transaction commit.
   * Non-blocking when real SMTP is configured so mobile requests never wait on SMTP;
   * awaits targeted flush of the caller's outbox IDs in local/test capture mode.
   */
  async dispatchAfterCommit(ids?: string[]): Promise<void> {
    if (this.config.mailjetApiKey || this.config.smtpHost) {
      void this.flushPending();
      return;
    }
    if (ids && ids.length > 0) {
      await this.deliverByIds(ids);
      return;
    }
    await this.flushPending();
  }

  private async claimRows(ids?: string[]): Promise<ClaimedOutboxRow[]> {
    const leaseUntil = new Date(Date.now() + CLAIM_LEASE_MS);
    if (ids && ids.length > 0) {
      return this.prisma.$queryRaw<ClaimedOutboxRow[]>`
        WITH claimed AS (
          SELECT id
          FROM mail_outbox
          WHERE id = ANY(${ids}::uuid[])
            AND status = 'pending'::"OutboxStatus"
            AND next_retry_at <= NOW()
          FOR UPDATE SKIP LOCKED
        )
        UPDATE mail_outbox m
        SET next_retry_at = ${leaseUntil}
        FROM claimed
        WHERE m.id = claimed.id
        RETURNING m.id, m."to", m.subject, m.text, m.html, m.attempts
      `;
    }

    return this.prisma.$queryRaw<ClaimedOutboxRow[]>`
      WITH claimed AS (
        SELECT id
        FROM mail_outbox
        WHERE status = 'pending'::"OutboxStatus"
          AND next_retry_at <= NOW()
        ORDER BY created_at ASC
        LIMIT ${BATCH_SIZE}
        FOR UPDATE SKIP LOCKED
      )
      UPDATE mail_outbox m
      SET next_retry_at = ${leaseUntil}
      FROM claimed
      WHERE m.id = claimed.id
      RETURNING m.id, m."to", m.subject, m.text, m.html, m.attempts
    `;
  }

  private async deliverClaimed(rows: ClaimedOutboxRow[]): Promise<number> {
    let processed = 0;
    for (const row of rows) {
      processed += 1;
      try {
        await this.mailService.send({
          to: row.to,
          subject: row.subject,
          text: row.text,
          html: row.html ?? undefined,
        });
        await this.prisma.mailOutbox.update({
          where: { id: row.id },
          data: {
            status: 'sent',
            attempts: row.attempts + 1,
            sentAt: new Date(),
            lastError: null,
          },
        });
      } catch (error) {
        const nextAttempt = row.attempts + 1;
        const isTerminal = nextAttempt >= MAX_OUTBOX_ATTEMPTS;
        const delayMs = BACKOFF_MS[Math.min(row.attempts, BACKOFF_MS.length - 1)];
        const errMessage = error instanceof Error ? error.message : String(error);

        this.logger.warn(
          `Outbox mail ${row.id} failed (attempt ${nextAttempt}/${MAX_OUTBOX_ATTEMPTS}): ${errMessage}`,
        );

        await this.prisma.mailOutbox.update({
          where: { id: row.id },
          data: {
            status: isTerminal ? 'failed' : 'pending',
            attempts: nextAttempt,
            lastError: errMessage.slice(0, 500),
            nextRetryAt: new Date(Date.now() + delayMs),
          },
        });
      }
    }
    return processed;
  }

  private async deliverByIds(ids: string[]): Promise<number> {
    try {
      const claimed = await this.claimRows(ids);
      return await this.deliverClaimed(claimed);
    } catch (error) {
      this.logger.error(
        'Failed to deliver targeted mail_outbox items',
        error instanceof Error ? error.stack : String(error),
      );
      return 0;
    }
  }

  flushPending(): Promise<number> {
    if (this.inFlightFlush) {
      return Promise.resolve(0);
    }

    const work = (async () => {
      try {
        const claimed = await this.claimRows();
        return await this.deliverClaimed(claimed);
      } catch (error) {
        this.logger.error(
          'Failed to drain mail_outbox',
          error instanceof Error ? error.stack : String(error),
        );
        return 0;
      } finally {
        this.inFlightFlush = null;
      }
    })();

    this.inFlightFlush = work;
    return work;
  }
}
