import {
  CallHandler,
  ExecutionContext,
  HttpStatus,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { createHash } from 'node:crypto';
import { map, Observable } from 'rxjs';

export function computeWeakEtag(body: unknown): string {
  const normalized =
    body && typeof body === 'object' && !Array.isArray(body)
      ? Object.fromEntries(
          Object.entries(body as Record<string, unknown>).filter(([key]) => key !== 'serverNow'),
        )
      : body;
  const digest = createHash('sha256')
    .update(JSON.stringify(normalized ?? null))
    .digest('base64url')
    .slice(0, 27);
  return `W/"${digest}"`;
}

function matchesIfNoneMatch(header: string | string[] | undefined, etag: string): boolean {
  if (!header) {
    return false;
  }
  const raw = Array.isArray(header) ? header.join(',') : header;
  return raw
    .split(',')
    .map((part) => part.trim())
    .some((candidate) => candidate === '*' || candidate === etag);
}

@Injectable()
export class EtagInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = context.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();

    return next.handle().pipe(
      map((body: unknown) => {
        if (request.method !== 'GET' || body === undefined || body === null) {
          return body;
        }
        const etag = computeWeakEtag(body);
        response.setHeader('ETag', etag);
        response.setHeader('Cache-Control', 'private, no-cache');

        if (matchesIfNoneMatch(request.headers['if-none-match'], etag)) {
          response.status(HttpStatus.NOT_MODIFIED);
          return undefined;
        }
        return body;
      }),
    );
  }
}
