-- Align development databases that applied the initial NOT NULL draft.
ALTER TABLE "invite_links" ALTER COLUMN "encrypted_token" DROP NOT NULL;
