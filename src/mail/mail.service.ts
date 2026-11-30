import { Injectable, Logger } from '@nestjs/common';
import { appendFile } from 'node:fs/promises';
import * as nodemailer from 'nodemailer';
import { AppConfigService } from '../config/app-config.service';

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

  constructor(private readonly config: AppConfigService) {
    this.fromAddress = this.config.mailFrom;
    const host = this.config.smtpHost;
    if (host) {
      const port = this.config.smtpPort;
      const user = this.config.smtpUser;
      const pass = this.config.smtpPass;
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
    const captureFile = this.config.mailCaptureFile;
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

    if (!this.config.isTest) {
      this.logger.log(`[DEV MAIL] subject="${mail.subject}" (SMTP_HOST not configured)`);
    }
  }
}
