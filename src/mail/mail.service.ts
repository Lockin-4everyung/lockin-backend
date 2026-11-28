import { Injectable, Logger } from '@nestjs/common';
import { appendFile } from 'node:fs/promises';
import * as nodemailer from 'nodemailer';

export interface OutgoingMail {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private readonly transporter: nodemailer.Transporter | null;
  private readonly fromAddress: string;

  constructor() {
    this.fromAddress = process.env.MAIL_FROM || 'LockIn <no-reply@lockin.local>';
    const host = process.env.SMTP_HOST?.trim();
    if (host) {
      const port = Number(process.env.SMTP_PORT ?? 587);
      const user = process.env.SMTP_USER?.trim();
      const pass = process.env.SMTP_PASS;
      this.transporter = nodemailer.createTransport({
        host,
        port,
        secure: port === 465,
        auth: user ? { user, pass } : undefined,
      });
    } else {
      this.transporter = null;
    }
  }

  async send(mail: OutgoingMail): Promise<void> {
    const captureFile = process.env.NODE_ENV !== 'production' ? process.env.MAIL_CAPTURE_FILE : undefined;
    if (captureFile) {
      await appendFile(
        captureFile,
        `${JSON.stringify({ ...mail, sentAt: new Date().toISOString() })}\n`,
        'utf8',
      );
    }

    if (this.transporter) {
      await this.transporter.sendMail({
        from: this.fromAddress,
        to: mail.to,
        subject: mail.subject,
        text: mail.text,
        html: mail.html,
      });
      return;
    }

    if (process.env.NODE_ENV !== 'test') {
      this.logger.log(`[DEV MAIL] subject="${mail.subject}" (SMTP_HOST not configured)`);
    }
  }
}
