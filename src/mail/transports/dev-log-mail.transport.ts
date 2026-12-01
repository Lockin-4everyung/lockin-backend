import { Logger } from '@nestjs/common';
import { MailTransport, OutgoingMail } from '../mail-transport.interface';

export class DevLogMailTransport implements MailTransport {
  private readonly logger = new Logger(DevLogMailTransport.name);

  constructor(private readonly silent: boolean) {}

  async send(mail: OutgoingMail): Promise<void> {
    if (!this.silent) {
      this.logger.log(`[DEV MAIL] subject="${mail.subject}" (SMTP_HOST not configured)`);
    }
  }
}
