import * as Sentry from '@sentry/node';
import { redactSensitiveUrl } from './redact-url';

export interface SentryOptions {
  dsn?: string;
  environment: string;
  tracesSampleRate: number;
}

export function initSentry(options: SentryOptions): boolean {
  if (!options.dsn || options.environment === 'test') {
    return false;
  }

  Sentry.init({
    dsn: options.dsn,
    environment: options.environment,
    tracesSampleRate: options.tracesSampleRate,
  });

  return true;
}

export function captureServerException(
  exception: unknown,
  context: { requestId?: string; method?: string; url?: string },
): void {
  if (!Sentry.isInitialized()) {
    return;
  }

  Sentry.withScope((scope) => {
    if (context.requestId) {
      scope.setTag('requestId', context.requestId);
    }
    if (context.method) {
      scope.setTag('http.method', context.method);
    }
    if (context.url) {
      scope.setExtra('url', redactSensitiveUrl(context.url));
    }
    Sentry.captureException(exception);
  });
}
