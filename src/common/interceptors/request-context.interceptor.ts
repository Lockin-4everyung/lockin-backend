import {
  CallHandler,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NestInterceptor,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { Observable, tap } from 'rxjs';
import { AppConfigService } from '../../config/app-config.service';
import { redactSensitiveUrl } from '../redact-url';

@Injectable()
export class RequestContextInterceptor implements NestInterceptor {
  private readonly logger = new Logger('HTTP');

  constructor(private readonly config: AppConfigService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = context.switchToHttp();
    const request = http.getRequest<Request & { requestId?: string }>();
    const response = http.getResponse<Response>();
    const startedAt = Date.now();
    const safeUrl = redactSensitiveUrl(request.originalUrl ?? request.url);

    return next.handle().pipe(
      tap({
        next: () => {
          if (!this.config.isTest) {
            this.logger.log(
              `${request.method} ${safeUrl} ${response.statusCode} ${Date.now() - startedAt}ms [${request.requestId ?? '-'}]`,
            );
          }
        },
        error: (err: unknown) => {
          if (!this.config.isTest) {
            const status =
              err instanceof HttpException ? err.getStatus() : HttpStatus.INTERNAL_SERVER_ERROR;
            const line = `${request.method} ${safeUrl} ${status} ${Date.now() - startedAt}ms [${request.requestId ?? '-'}]`;
            if (status >= 500) {
              this.logger.error(line);
            } else {
              this.logger.warn(line);
            }
          }
        },
      }),
    );
  }
}
