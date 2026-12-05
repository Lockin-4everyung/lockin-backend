export interface OutgoingMail {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

export interface MailTransport {
  send(mail: OutgoingMail): Promise<void>;
  close?(): Promise<void> | void;
}

export const MAIL_TRANSPORT = Symbol('MAIL_TRANSPORT');
