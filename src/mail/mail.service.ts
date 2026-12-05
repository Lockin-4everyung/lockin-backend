import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import { MAIL_TRANSPORT, MailTransport, OutgoingMail } from './mail-transport.interface';

export { OutgoingMail };

@Injectable()
export class MailService implements OnModuleDestroy {
  constructor(@Inject(MAIL_TRANSPORT) private readonly transport: MailTransport) {}

  async send(mail: OutgoingMail): Promise<void> {
    await this.transport.send(mail);
  }

  async onModuleDestroy(): Promise<void> {
    await this.transport.close?.();
  }
}
