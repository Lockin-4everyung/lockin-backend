import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

function getEncryptionKey(): Buffer {
  const secret =
    process.env.INVITE_TOKEN_SECRET ||
    process.env.JWT_ACCESS_SECRET ||
    'lockin-local-dev-access-secret-key-2026';
  return createHash('sha256').update(secret).digest();
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function generateInviteToken(): string {
  return randomBytes(24).toString('base64url');
}

export function encryptInviteToken(token: string): string {
  const key = getEncryptionKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}.${tag.toString('hex')}.${ciphertext.toString('hex')}`;
}

export function decryptInviteToken(encoded: string): string {
  const [ivHex, tagHex, dataHex] = encoded.split('.');
  if (!ivHex || !tagHex || !dataHex) {
    throw new Error('Malformed encrypted invite token');
  }
  const key = getEncryptionKey();
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(dataHex, 'hex')),
    decipher.final(),
  ]);
  return plaintext.toString('utf8');
}

export function buildInviteUrl(token: string): string {
  const base = (process.env.INVITE_LINK_BASE_URL || 'lockin://invite').replace(/\/+$/, '');
  return `${base}/${token}`;
}
