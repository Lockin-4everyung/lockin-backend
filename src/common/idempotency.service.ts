import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { domainError, ErrorCode } from './error-codes';

function canonicalize(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalize).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalize(v)}`).join(',')}}`;
}

export function hashCommandPayload(payload: unknown): string {
  return createHash('sha256').update(canonicalize(payload)).digest('hex');
}

export interface IdempotentResult<T> {
  statusCode: number;
  body: T;
  replayed: boolean;
}

@Injectable()
export class IdempotencyService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Runs a write command inside a transaction with (actorId, requestId) idempotency.
   * When requestId is omitted, runs the transaction without storing a receipt.
   */
  async execute<T extends Prisma.InputJsonValue>(params: {
    actorId: string;
    requestId?: string;
    command: string;
    payload: unknown;
    statusCode?: number;
    onReplayCheck?: (tx: Prisma.TransactionClient, tServer: Date) => Promise<void>;
    handler: (tx: Prisma.TransactionClient, tServer: Date) => Promise<T>;
  }): Promise<IdempotentResult<T>> {
    const {
      actorId,
      requestId,
      command,
      payload,
      statusCode = HttpStatus.OK,
      onReplayCheck,
      handler,
    } = params;

    return this.prisma.$transaction(async (tx) => {
      if (!requestId) {
        const tServer = new Date();
        const body = await handler(tx, tServer);
        return { statusCode, body, replayed: false };
      }

      // Serialize requests sharing a receipt key before capturing authoritative server time.
      await tx.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(hashtextextended(${JSON.stringify([actorId, requestId])}, 0))) AS receipt_lock`;
      const tServer = new Date();
      const payloadHash = hashCommandPayload({ command, payload });
      const existing = await tx.commandReceipt.findUnique({
        where: { actorId_requestId: { actorId, requestId } },
      });

      if (existing) {
        if (existing.payloadHash !== payloadHash || existing.command !== command) {
          throw domainError(
            HttpStatus.CONFLICT,
            ErrorCode.RequestConflict,
            'Request ID was already used with a different command or payload',
          );
        }
        if (onReplayCheck) {
          await onReplayCheck(tx, tServer);
        }
        return {
          statusCode: existing.statusCode,
          body: existing.responseJson as unknown as T,
          replayed: true,
        };
      }

      const body = await handler(tx, tServer);
      await tx.commandReceipt.create({
        data: {
          actorId,
          requestId,
          command,
          payloadHash,
          statusCode,
          responseJson: body,
        },
      });
      return { statusCode, body, replayed: false };
    });
  }
}
