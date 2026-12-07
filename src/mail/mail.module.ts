import { Module } from '@nestjs/common';
import { AppConfigService } from '../config/app-config.service';
import { MailOutboxService } from './mail-outbox.service';
import { MailService } from './mail.service';
import { MailTemplateService } from './mail-template.service';
import { MAIL_TRANSPORT, MailTransport } from './mail-transport.interface';
import { CompositeMailTransport } from './transports/composite-mail.transport';
import { DevLogMailTransport } from './transports/dev-log-mail.transport';
import { FileCaptureMailTransport } from './transports/file-capture-mail.transport';
import { MailjetHttpMailTransport } from './transports/mailjet-http-mail.transport';
import { SmtpMailTransport } from './transports/smtp-mail.transport';

@Module({
  providers: [
    {
      provide: MAIL_TRANSPORT,
      inject: [AppConfigService],
      useFactory: (config: AppConfigService): MailTransport => {
        const transports: MailTransport[] = [];
        if (config.mailCaptureFile) {
          transports.push(new FileCaptureMailTransport(config.mailCaptureFile));
        }
        if (config.mailjetApiKey && config.mailjetSecretKey) {
          transports.push(
            new MailjetHttpMailTransport(config.mailFrom, {
              apiKey: config.mailjetApiKey,
              secretKey: config.mailjetSecretKey,
            }),
          );
        } else if (config.smtpHost) {
          transports.push(
            new SmtpMailTransport(config.mailFrom, {
              host: config.smtpHost,
              port: config.smtpPort,
              user: config.smtpUser,
              pass: config.smtpPass,
            }),
          );
        } else {
          transports.push(new DevLogMailTransport(config.isTest));
        }
        return transports.length === 1 ? transports[0] : new CompositeMailTransport(transports);
      },
    },
    MailService,
    MailOutboxService,
    MailTemplateService,
  ],
  exports: [MailOutboxService, MailTemplateService],
})
export class MailModule {}
