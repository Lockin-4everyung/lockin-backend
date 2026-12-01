import { Inject, Injectable } from '@nestjs/common';
import { MAIL_TRANSPORT, MailTransport, OutgoingMail } from './mail-transport.interface';

export { OutgoingMail };

@Injectable()
export class MailService {
  constructor(@Inject(MAIL_TRANSPORT) private readonly transport: MailTransport) {}

  async send(mail: OutgoingMail): Promise<void> {
    await this.transport.send(mail);
  }
}
