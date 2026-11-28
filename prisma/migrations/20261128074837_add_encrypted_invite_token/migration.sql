-- Old links can still be resolved by their hash; their plaintext cannot be recovered.
ALTER TABLE "invite_links" ADD COLUMN "encrypted_token" TEXT;
