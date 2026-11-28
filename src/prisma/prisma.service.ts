import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  async onModuleInit(): Promise<void> {
    await this.$connect();
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }

  /**
   * Acquires a PostgreSQL row-level FOR UPDATE lock on a commitment inside a transaction
   * to serialize concurrent state transitions (cancel, RSVP, check-in, update).
   */
  async lockCommitment(tx: Prisma.TransactionClient, commitmentId: string): Promise<void> {
    await tx.$queryRaw`SELECT id FROM commitments WHERE id = ${commitmentId}::uuid FOR UPDATE`;
  }
}
