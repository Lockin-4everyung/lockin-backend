import { createParamDecorator, ExecutionContext, HttpStatus } from '@nestjs/common';
import { domainError, ErrorCode } from '../error-codes';

const MAX_IDEMPOTENCY_KEY_LENGTH = 128;

export const IdempotencyKey = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): string | undefined => {
    const request = ctx.switchToHttp().getRequest<{
      headers: Record<string, string | string[] | undefined>;
    }>();
    const raw = request.headers['idempotency-key'];
    const value = Array.isArray(raw) ? raw[0] : raw;
    if (value === undefined) {
      return undefined;
    }
    const trimmed = value.trim();
    if (!trimmed) {
      return undefined;
    }
    if (trimmed.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
      throw domainError(
        HttpStatus.BAD_REQUEST,
        ErrorCode.ValidationError,
        `Idempotency-Key must not exceed ${MAX_IDEMPOTENCY_KEY_LENGTH} characters`,
      );
    }
    return trimmed;
  },
);
