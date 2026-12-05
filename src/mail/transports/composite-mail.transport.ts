import { MailTransport, OutgoingMail } from '../mail-transport.interface';

export class CompositeMailTransport implements MailTransport {
  constructor(private readonly transports: MailTransport[]) {}

  async send(mail: OutgoingMail): Promise<void> {
    for (const transport of this.transports) {
      await transport.send(mail);
    }
  }

  async close(): Promise<void> {
    for (const transport of this.transports) {
      await transport.close?.();
    }
  }
}
