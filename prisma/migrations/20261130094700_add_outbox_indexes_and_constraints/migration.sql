-- Add transactional mail outbox table, composite query/cleanup indexes, and time invariant check constraint

CREATE TYPE "OutboxStatus" AS ENUM ('pending', 'sent', 'failed');

CREATE TABLE "mail_outbox" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "to" TEXT NOT NULL,
  "subject" TEXT NOT NULL,
  "text" TEXT NOT NULL,
  "html" TEXT,
  "status" "OutboxStatus" NOT NULL DEFAULT 'pending',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "last_error" TEXT,
  "next_retry_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "sent_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "mail_outbox_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "mail_outbox_status_next_retry_at_idx" ON "mail_outbox"("status", "next_retry_at");
CREATE INDEX "otp_challenges_expires_at_idx" ON "otp_challenges"("expires_at");
CREATE INDEX "command_receipts_created_at_idx" ON "command_receipts"("created_at");

DROP INDEX IF EXISTS "memberships_user_id_idx";
CREATE INDEX "memberships_user_id_response_idx" ON "memberships"("user_id", "response");

DROP INDEX IF EXISTS "invitations_target_email_idx";
CREATE INDEX "invitations_target_email_revoked_at_expires_at_idx" ON "invitations"("target_email", "revoked_at", "expires_at");

ALTER TABLE "commitments"
  ADD CONSTRAINT "commitments_ends_after_starts_chk" CHECK ("ends_at" > "starts_at");
