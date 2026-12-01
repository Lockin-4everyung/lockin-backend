import 'dotenv/config';
import 'reflect-metadata';
import {
  HttpStatus,
  Logger,
  ValidationError,
  ValidationPipe,
  VersioningType,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import compression from 'compression';
import { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';
import { randomUUID } from 'node:crypto';
import { AppModule } from './app.module';
import { domainError, ErrorCode } from './common/error-codes';
import { AppConfigService } from './config/app-config.service';

function flattenValidationErrors(errors: ValidationError[]): string[] {
  const messages: string[] = [];
  for (const err of errors) {
    if (err.constraints) {
      messages.push(...Object.values(err.constraints));
    }
    if (err.children && err.children.length > 0) {
      messages.push(...flattenValidationErrors(err.children));
    }
  }
  return messages.length > 0 ? messages : ['Validation failed'];
}

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule);
  const appConfig = app.get(AppConfigService);

  app.use(helmet());
  app.use(compression());
  app.use((req: Request & { requestId?: string }, res: Response, next: NextFunction) => {
    const rawId = req.headers['x-request-id'];
    const headerId = Array.isArray(rawId) ? rawId[0] : rawId;
    const requestId =
      headerId && headerId.trim().length > 0 && headerId.trim().length <= 128
        ? headerId.trim()
        : randomUUID();
    req.requestId = requestId;
    res.setHeader('X-Request-Id', requestId);
    res.setHeader('X-Server-Time', new Date().toISOString());
    next();
  });
  app.enableCors({
    origin: appConfig.corsOrigins,
    credentials: true,
  });
  app.setGlobalPrefix('api', {
    exclude: ['health', 'health/live', 'health/ready'],
  });
  app.enableVersioning({
    type: VersioningType.URI,
    defaultVersion: '1',
  });
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      exceptionFactory: (errors) =>
        domainError(
          HttpStatus.BAD_REQUEST,
          ErrorCode.ValidationError,
          flattenValidationErrors(errors),
        ),
    }),
  );
  app.enableShutdownHooks();

  if (appConfig.enableSwagger) {
    const config = new DocumentBuilder()
      .setTitle('LockIn Backend API')
      .setDescription('Study Commitment and Invitation Management API')
      .setVersion('1.0.0')
      .addBearerAuth()
      .addTag('Auth', 'Email OTP authentication, token refresh, and profile management.')
      .addTag('Schedule', 'Personal schedule and session history queries.')
      .addTag('Invitations', 'Preview, respond to, or resend session invitations.')
      .addTag('Participation', 'Confirm attendance and report a session outcome.')
      .addTag('Commitments', 'Create, retrieve, update, cancel, and withdraw from study commitments.')
      .build();
    const document = SwaggerModule.createDocument(app, config);
    SwaggerModule.setup('api/docs', app, document, {
      jsonDocumentUrl: '/api/docs-json',
      swaggerOptions: { tryItOutEnabled: true, persistAuthorization: false },
    });
  }

  await app.listen(appConfig.port, '0.0.0.0');
  const baseUrl = await app.getUrl();
  if (appConfig.enableSwagger) {
    Logger.log(`Swagger: ${baseUrl}/api/docs`, 'Bootstrap');
  } else {
    Logger.log(`Listening on ${baseUrl}`, 'Bootstrap');
  }
}

bootstrap().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
