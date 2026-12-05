import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  UseInterceptors,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user.decorator';
import { ApiErrorDto } from '../common/api-error.dto';
import { IdempotencyKey } from '../common/decorators/idempotency-key.decorator';
import { EtagInterceptor } from '../common/interceptors/etag.interceptor';
import { ParseUuidOrNotFoundPipe } from '../common/pipes/parse-uuid-or-not-found.pipe';
import { CommitmentsService } from './commitments.service';
import { CommitmentDetailDto, WithdrawResponseDto } from './dto/commitment.dto';
import { CreateCommitmentDto } from './dto/create-commitment.dto';
import { UpdateCommitmentDto } from './dto/update-commitment.dto';

const commitmentUuidPipe = new ParseUuidOrNotFoundPipe();

@ApiTags('Commitments')
@ApiBearerAuth()
@Controller('commitments')
export class CommitmentsController {
  constructor(private readonly commitments: CommitmentsService) {}

  @Post()
  @ApiOperation({ summary: 'Create a study commitment, invite slots, and shared invite link' })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Client request ID for safe retries',
  })
  @ApiCreatedResponse({ type: CommitmentDetailDto })
  @ApiResponse({ status: 400, type: ApiErrorDto })
  @ApiResponse({ status: 401, type: ApiErrorDto })
  @ApiResponse({ status: 409, type: ApiErrorDto })
  create(
    @CurrentUser() actor: AuthUser,
    @Body() body: CreateCommitmentDto,
    @IdempotencyKey() idempotencyKey?: string,
  ): Promise<CommitmentDetailDto> {
    return this.commitments.create(actor, body, idempotencyKey);
  }

  @Get(':id')
  @UseInterceptors(EtagInterceptor)
  @ApiOperation({
    summary: 'Get commitment detail, roster, check-ins, and outcomes (Creator or Accepted)',
  })
  @ApiParam({ name: 'id', description: 'Commitment UUID' })
  @ApiOkResponse({ type: CommitmentDetailDto })
  @ApiResponse({ status: 304, description: 'Not Modified when If-None-Match matches current ETag' })
  @ApiResponse({ status: 401, type: ApiErrorDto })
  @ApiResponse({ status: 404, type: ApiErrorDto })
  findOne(
    @CurrentUser() actor: AuthUser,
    @Param('id', commitmentUuidPipe) id: string,
  ): Promise<CommitmentDetailDto> {
    return this.commitments.findOne(actor, id);
  }

  @Patch(':id')
  @ApiOperation({
    summary: 'Update commitment details or invitees before check-in opens (Creator only)',
  })
  @ApiParam({ name: 'id', description: 'Commitment UUID' })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Client request ID for safe retries',
  })
  @ApiOkResponse({ type: CommitmentDetailDto })
  @ApiResponse({ status: 400, type: ApiErrorDto })
  @ApiResponse({ status: 401, type: ApiErrorDto })
  @ApiResponse({ status: 403, type: ApiErrorDto })
  @ApiResponse({ status: 404, type: ApiErrorDto })
  @ApiResponse({ status: 409, type: ApiErrorDto })
  update(
    @CurrentUser() actor: AuthUser,
    @Param('id', commitmentUuidPipe) id: string,
    @Body() body: UpdateCommitmentDto,
    @IdempotencyKey() idempotencyKey?: string,
  ): Promise<CommitmentDetailDto> {
    return this.commitments.update(actor, id, body, idempotencyKey);
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Cancel commitment before check-in opens (Creator only)' })
  @ApiParam({ name: 'id', description: 'Commitment UUID' })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Client request ID for safe retries',
  })
  @ApiOkResponse({ type: CommitmentDetailDto })
  @ApiResponse({ status: 401, type: ApiErrorDto })
  @ApiResponse({ status: 403, type: ApiErrorDto })
  @ApiResponse({ status: 404, type: ApiErrorDto })
  @ApiResponse({ status: 409, type: ApiErrorDto })
  cancel(
    @CurrentUser() actor: AuthUser,
    @Param('id', commitmentUuidPipe) id: string,
    @IdempotencyKey() idempotencyKey?: string,
  ): Promise<CommitmentDetailDto> {
    return this.commitments.cancel(actor, id, idempotencyKey);
  }

  @Post(':id/withdraw')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Withdraw acceptance after the commitment schedule has changed' })
  @ApiParam({ name: 'id', description: 'Commitment UUID' })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Client request ID for safe retries',
  })
  @ApiOkResponse({ type: WithdrawResponseDto })
  @ApiResponse({ status: 401, type: ApiErrorDto })
  @ApiResponse({ status: 403, type: ApiErrorDto })
  @ApiResponse({ status: 404, type: ApiErrorDto })
  @ApiResponse({ status: 409, type: ApiErrorDto })
  withdraw(
    @CurrentUser() actor: AuthUser,
    @Param('id', commitmentUuidPipe) id: string,
    @IdempotencyKey() idempotencyKey?: string,
  ): Promise<WithdrawResponseDto> {
    return this.commitments.withdrawAfterChange(actor, id, idempotencyKey);
  }
}
