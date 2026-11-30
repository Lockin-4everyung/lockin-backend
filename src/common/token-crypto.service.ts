import { Injectable } from '@nestjs/common';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { AppConfigService } from '../config/app-config.service';

@Injectable()
export class TokenCryptoService {
  private readonly encryptionKey: Buffer;

  constructor(private readonly config: AppConfigService) {
    this.encryptionKey = createHash('sha256').update(this.config.inviteTokenSecret).digest();
  }

  sha256Hex(value: string): string {
    return createHash('sha256').update(value).digest('hex');
  }

  generateInviteToken(): string {
    return randomBytes(24).toString('base64url');
  }

  encryptInviteToken(token: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.encryptionKey, iv);
    const ciphertext = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${iv.toString('hex')}.${tag.toString('hex')}.${ciphertext.toString('hex')}`;
  }

  decryptInviteToken(encoded: string): string {
    const [ivHex, tagHex, dataHex] = encoded.split('.');
    if (!ivHex || !tagHex || !dataHex) {
      throw new Error('Malformed encrypted invite token');
    }
    const decipher = createDecipheriv('aes-256-gcm', this.encryptionKey, Buffer.from(ivHex, 'hex'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(dataHex, 'hex')),
      decipher.final(),
    ]);
    return plaintext.toString('utf8');
  }

  buildInviteUrl(token: string): string {
    return `${this.config.inviteLinkBaseUrl}/${token}`;
  }
}
