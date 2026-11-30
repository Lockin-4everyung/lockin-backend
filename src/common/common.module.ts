import { Global, Module } from '@nestjs/common';
import { IdempotencyService } from './idempotency.service';
import { TokenCryptoService } from './token-crypto.service';

@Global()
@Module({
  providers: [IdempotencyService, TokenCryptoService],
  exports: [IdempotencyService, TokenCryptoService],
})
export class CommonModule {}
