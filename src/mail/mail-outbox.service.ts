import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AppConfigService } from '../config/app-config.service';
import { PrismaService } from '../prisma/prisma.service';
import { MailService, OutgoingMail } from './mail.service';

const MAX_OUTBOX_ATTEMPTS = 5;
const POLL_INTERVAL_MS = 5_000;
const BATCH_SIZE = 20;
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
  private draining = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly mailService: MailService,
    private readonly config: AppConfigService,
  ) {}

  onModuleInit(): void {
    if (!this.config.isTest) {
      this.timer = setInterval(() => {
        void this.flushPending();
      }, POLL_INTERVAL_MS);
      this.timer.unref();
    }
  }

  onModuleDestroy(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /**
   * Persists an outgoing email inside the caller's database transaction
   * (Transactional Outbox Pattern).
   */
  async enqueue(tx: Prisma.TransactionClient, mail: OutgoingMail): Promise<void> {
    await tx.mailOutbox.create({
      data: {
        to: mail.to,
        subject: mail.subject,
        text: mail.text,
        html: mail.html ?? null,
      },
    });
  }

  /**
   * Triggers outbox delivery after transaction commit.
   * Non-blocking when real SMTP is configured so mobile requests never wait on SMTP;
   * awaits immediate flush in local/test capture mode for deterministic verification.
   */
  async dispatchAfterCommit(): Promise<void> {
    if (this.config.smtpHost) {
      void this.flushPending();
      return;
    }
    await this.flushPending();
  }

  async flushPending(): Promise<number> {
    if (this.draining) {
      return 0;
    }
    this.draining = true;
    let processed = 0;

    try {
      const due = await this.prisma.$queryRaw<ClaimedOutboxRow[]>`
        SELECT id, "to", subject, text, html, attempts
        FROM mail_outbox
        WHERE status = 'pending'::"OutboxStatus"
          AND next_retry_at <= NOW()
        ORDER BY created_at ASC
        LIMIT ${BATCH_SIZE}
        FOR UPDATE SKIP LOCKED
      `;

      for (const row of due) {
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
    } catch (error) {
      this.logger.error(
        'Failed to drain mail_outbox',
        error instanceof Error ? error.stack : String(error),
      );
    } finally {
      this.draining = false;
    }

    return processed;
  }
}
