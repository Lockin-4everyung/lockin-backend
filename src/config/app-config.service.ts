import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppConfig, NodeEnv } from './app-config';

@Injectable()
export class AppConfigService {
  constructor(private readonly config: ConfigService<AppConfig, true>) {}

  get nodeEnv(): NodeEnv {
    return this.config.get('nodeEnv', { infer: true });
  }

  get isProduction(): boolean {
    return this.nodeEnv === 'production';
  }

  get isTest(): boolean {
    return this.nodeEnv === 'test';
  }

  get port(): number {
    return this.config.get('port', { infer: true });
  }

  get jwtAccessSecret(): string {
    return this.config.get('jwtAccessSecret', { infer: true });
  }

  get jwtAccessTtlSeconds(): number {
    return this.config.get('jwtAccessTtlSeconds', { infer: true });
  }

  get jwtRefreshTtlSeconds(): number {
    return this.config.get('jwtRefreshTtlSeconds', { infer: true });
  }

  get inviteTokenSecret(): string {
    return this.config.get('inviteTokenSecret', { infer: true });
  }

  get inviteLinkBaseUrl(): string {
    return this.config.get('inviteLinkBaseUrl', { infer: true });
  }

  get mailFrom(): string {
    return this.config.get('mailFrom', { infer: true });
  }

  get mailjetApiKey(): string | undefined {
    return this.config.get('mailjetApiKey', { infer: true });
  }

  get mailjetSecretKey(): string | undefined {
    return this.config.get('mailjetSecretKey', { infer: true });
  }

  get smtpHost(): string | undefined {
    return this.config.get('smtpHost', { infer: true });
  }

  get smtpPort(): number {
    return this.config.get('smtpPort', { infer: true });
  }

  get smtpUser(): string | undefined {
    return this.config.get('smtpUser', { infer: true });
  }

  get smtpPass(): string | undefined {
    return this.config.get('smtpPass', { infer: true });
  }

  get mailCaptureFile(): string | undefined {
    return this.config.get('mailCaptureFile', { infer: true });
  }

  get corsOrigins(): string[] | true {
    return this.config.get('corsOrigins', { infer: true });
  }

  get enableSwagger(): boolean {
    return this.config.get('enableSwagger', { infer: true });
  }

  get throttleTtlMs(): number {
    return this.config.get('throttleTtlMs', { infer: true });
  }

  get throttleLimit(): number {
    return this.config.get('throttleLimit', { infer: true });
  }

  get mailOutboxPollIntervalMs(): number {
    return this.config.get('mailOutboxPollIntervalMs', { infer: true });
  }

  get sentryDsn(): string | undefined {
    return this.config.get('sentryDsn', { infer: true });
  }

  get sentryTracesSampleRate(): number {
    return this.config.get('sentryTracesSampleRate', { infer: true });
  }
}
