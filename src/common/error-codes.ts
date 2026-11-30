import { HttpException, HttpStatus } from '@nestjs/common';

export enum ErrorCode {
  AuthRequired = 'AUTH_REQUIRED',
  InvalidOtp = 'INVALID_OTP',
  OtpRateLimited = 'OTP_RATE_LIMITED',
  RateLimited = 'RATE_LIMITED',
  Forbidden = 'FORBIDDEN',
  NotFound = 'NOT_FOUND',
  InviteUnavailable = 'INVITE_UNAVAILABLE',
  WindowClosed = 'WINDOW_CLOSED',
  SessionCancelled = 'SESSION_CANCELLED',
  VersionConflict = 'VERSION_CONFLICT',
  RequestConflict = 'REQUEST_CONFLICT',
  ValidationError = 'VALIDATION_ERROR',
  CooldownActive = 'COOLDOWN_ACTIVE',
  InternalError = 'INTERNAL_ERROR',
}

export function domainError(
  status: HttpStatus,
  code: ErrorCode,
  message: string | string[],
): HttpException {
  return new HttpException(
    {
      statusCode: status,
      code,
      message,
      error: HttpStatus[status] ?? 'Error',
    },
    status,
  );
}
