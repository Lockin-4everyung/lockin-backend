import { appendFile } from 'node:fs/promises';
import { MailTransport, OutgoingMail } from '../mail-transport.interface';

export class FileCaptureMailTransport implements MailTransport {
  constructor(private readonly filePath: string) {}

  async send(mail: OutgoingMail): Promise<void> {
    await appendFile(
      this.filePath,
      `${JSON.stringify({ ...mail, sentAt: new Date().toISOString() })}\n`,
      'utf8',
    );
  }
}
