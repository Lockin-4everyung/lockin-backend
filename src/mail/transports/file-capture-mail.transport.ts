import { appendFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { MailTransport, OutgoingMail } from '../mail-transport.interface';

export class FileCaptureMailTransport implements MailTransport {
  constructor(private readonly filePath: string) {}

  async send(mail: OutgoingMail): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true });
    await appendFile(
      this.filePath,
      `${JSON.stringify({ ...mail, sentAt: new Date().toISOString() })}\n`,
      'utf8',
    );
  }
}
