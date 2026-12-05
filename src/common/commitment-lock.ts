import { Prisma } from '@prisma/client';

/**
 * Acquires a PostgreSQL row-level FOR UPDATE lock on a commitment inside a transaction
 * to serialize concurrent state transitions (cancel, RSVP, check-in, outcome, update).
 */
export async function lockCommitment(
  tx: Prisma.TransactionClient,
  commitmentId: string,
): Promise<void> {
  await tx.$queryRaw`SELECT id FROM commitments WHERE id = ${commitmentId}::uuid FOR UPDATE`;
}
