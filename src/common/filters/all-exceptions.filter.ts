import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { ThrottlerException } from '@nestjs/throttler';
import { Prisma } from '@prisma/client';
import { Request, Response } from 'express';
import { ErrorCode, httpReasonPhrase } from '../error-codes';
import { redactSensitiveUrl } from '../redact-url';
import { captureServerException } from '../sentry';

function defaultCodeForStatus(status: number): ErrorCode {
  switch (status) {
    case HttpStatus.BAD_REQUEST:
      return ErrorCode.ValidationError;
    case HttpStatus.UNAUTHORIZED:
      return ErrorCode.AuthRequired;
    case HttpStatus.FORBIDDEN:
      return ErrorCode.Forbidden;
    case HttpStatus.NOT_FOUND:
      return ErrorCode.NotFound;
    case HttpStatus.CONFLICT:
      return ErrorCode.RequestConflict;
    case HttpStatus.TOO_MANY_REQUESTS:
      return ErrorCode.RateLimited;
    case HttpStatus.SERVICE_UNAVAILABLE:
      return ErrorCode.ServiceUnavailable;
    default:
      return ErrorCode.InternalError;
  }
}

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const request = ctx.getRequest<Request & { requestId?: string }>();
    const response = ctx.getResponse<Response>();
    const requestId = request.requestId;

    if (exception instanceof ThrottlerException) {
      response.status(HttpStatus.TOO_MANY_REQUESTS).json({
        statusCode: HttpStatus.TOO_MANY_REQUESTS,
        code: ErrorCode.RateLimited,
        message: 'Too many requests. Please try again later.',
        error: httpReasonPhrase(HttpStatus.TOO_MANY_REQUESTS),
        ...(requestId ? { requestId } : {}),
      });
      return;
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const raw = exception.getResponse();

      if (typeof raw === 'object' && raw !== null) {
        const body = raw as Record<string, unknown>;
        const code = typeof body.code === 'string' ? body.code : defaultCodeForStatus(status);
        const message =
          typeof body.message === 'string' || Array.isArray(body.message)
            ? body.message
            : exception.message;
        const error = typeof body.error === 'string' ? body.error : httpReasonPhrase(status);

        response.status(status).json({
          statusCode: status,
          code,
          message,
          error,
          ...(requestId ? { requestId } : {}),
        });
        return;
      }

      response.status(status).json({
        statusCode: status,
        code: defaultCodeForStatus(status),
        message: typeof raw === 'string' ? raw : exception.message,
        error: httpReasonPhrase(status),
        ...(requestId ? { requestId } : {}),
      });
      return;
    }

    if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      if (exception.code === 'P2002') {
        response.status(HttpStatus.CONFLICT).json({
          statusCode: HttpStatus.CONFLICT,
          code: ErrorCode.RequestConflict,
          message: 'A conflicting record already exists',
          error: httpReasonPhrase(HttpStatus.CONFLICT),
          ...(requestId ? { requestId } : {}),
        });
        return;
      }
      if (exception.code === 'P2025') {
        response.status(HttpStatus.NOT_FOUND).json({
          statusCode: HttpStatus.NOT_FOUND,
          code: ErrorCode.NotFound,
          message: 'Resource not found',
          error: httpReasonPhrase(HttpStatus.NOT_FOUND),
          ...(requestId ? { requestId } : {}),
        });
        return;
      }
    }

    const detail =
      exception instanceof Error ? (exception.stack ?? exception.message) : String(exception);
    const safeUrl = redactSensitiveUrl(request.url);
    this.logger.error(`[${requestId ?? '-'}] ${request.method} ${safeUrl} -> 500`, detail);
    captureServerException(exception, {
      requestId,
      method: request.method,
      url: safeUrl,
    });

    response.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      code: ErrorCode.InternalError,
      message: 'Internal server error',
      error: httpReasonPhrase(HttpStatus.INTERNAL_SERVER_ERROR),
      ...(requestId ? { requestId } : {}),
    });
  }
}
