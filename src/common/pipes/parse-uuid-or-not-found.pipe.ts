import { HttpStatus, Injectable, PipeTransform } from '@nestjs/common';
import { domainError, ErrorCode } from '../error-codes';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class ParseUuidOrNotFoundPipe implements PipeTransform<string, string> {
  constructor(
    private readonly code: ErrorCode = ErrorCode.NotFound,
    private readonly message: string = 'Commitment not found',
  ) {}

  transform(value: string): string {
    if (!UUID_REGEX.test(value)) {
      throw domainError(HttpStatus.NOT_FOUND, this.code, this.message);
    }
    return value;
  }
}
