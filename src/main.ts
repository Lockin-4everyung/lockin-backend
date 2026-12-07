import 'dotenv/config';
import 'reflect-metadata';
import { ConsoleLogger, Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';
import { initSentry } from './common/sentry';
import { AppConfigService } from './config/app-config.service';

async function bootstrap(): Promise<void> {
  const isProd = process.env.NODE_ENV === 'production';
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    ...(isProd
      ? {
          logger: new ConsoleLogger({
            json: true,
            logLevels: ['log', 'warn', 'error', 'fatal'],
          }),
        }
      : {}),
  });
  const appConfig = app.get(AppConfigService);

  if (
    initSentry({
      dsn: appConfig.sentryDsn,
      environment: appConfig.nodeEnv,
      tracesSampleRate: appConfig.sentryTracesSampleRate,
    })
  ) {
    Logger.log(`Sentry enabled (${appConfig.nodeEnv})`, 'Bootstrap');
  }

  configureApp(app, appConfig);

  await app.listen(appConfig.port, '0.0.0.0');
  const baseUrl = await app.getUrl();
  if (appConfig.enableSwagger) {
    Logger.log(`Swagger: ${baseUrl}/api/docs`, 'Bootstrap');
  } else {
    Logger.log(`Listening on ${baseUrl}`, 'Bootstrap');
  }
}

bootstrap().catch((error: unknown) => {
  Logger.error(
    error instanceof Error ? error.message : String(error),
    error instanceof Error ? error.stack : undefined,
    'Bootstrap',
  );
  process.exitCode = 1;
});
