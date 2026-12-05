import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user.decorator';
import { ApiErrorDto } from '../common/api-error.dto';
import { IdempotencyKey } from '../common/decorators/idempotency-key.decorator';
import { ErrorCode } from '../common/error-codes';
import { ParseUuidOrNotFoundPipe } from '../common/pipes/parse-uuid-or-not-found.pipe';
import {
  InvitationPreviewDto,
  PendingInvitationsDto,
  PendingInvitationsQueryDto,
  ResendInvitationResponseDto,
  RespondInvitationDto,
  RespondInvitationResponseDto,
} from './dto/invitation.dto';
import { InvitationsService } from './invitations.service';

const inviteUuidPipe = new ParseUuidOrNotFoundPipe(
  ErrorCode.InviteUnavailable,
  'Invitation unavailable',
);

@ApiTags('Invitations')
@ApiBearerAuth()
@Controller()
export class InvitationsController {
  constructor(private readonly invitations: InvitationsService) {}

  @Get('me/invitations')
  @ApiOperation({ summary: 'List active pending invitations for the signed-in user' })
  @ApiQuery({ name: 'status', required: false, enum: ['pending'] })
  @ApiOkResponse({ type: PendingInvitationsDto })
  @ApiResponse({ status: 400, type: ApiErrorDto })
  @ApiResponse({ status: 401, type: ApiErrorDto })
  listPending(
    @CurrentUser() actor: AuthUser,
    @Query() _query: PendingInvitationsQueryDto,
  ): Promise<PendingInvitationsDto> {
    return this.invitations.listPending(actor);
  }

  @Get('invitations/by-token/:token')
  @ApiOperation({ summary: 'Preview an invitation bound to the signed-in email by invite token' })
  @ApiParam({ name: 'token', description: 'Shared invite link token' })
  @ApiOkResponse({ type: InvitationPreviewDto })
  @ApiResponse({ status: 401, type: ApiErrorDto })
  @ApiResponse({ status: 404, type: ApiErrorDto })
  preview(
    @CurrentUser() actor: AuthUser,
    @Param('token') token: string,
  ): Promise<InvitationPreviewDto> {
    return this.invitations.preview(actor, token);
  }

  @Post('invitations/by-token/:token/respond')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Accept or decline an invitation by token' })
  @ApiParam({ name: 'token', description: 'Shared invite link token' })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Client request ID for safe retries',
  })
  @ApiOkResponse({ type: RespondInvitationResponseDto })
  @ApiResponse({ status: 400, type: ApiErrorDto })
  @ApiResponse({ status: 401, type: ApiErrorDto })
  @ApiResponse({ status: 404, type: ApiErrorDto })
  @ApiResponse({ status: 409, type: ApiErrorDto })
  respond(
    @CurrentUser() actor: AuthUser,
    @Param('token') token: string,
    @Body() body: RespondInvitationDto,
    @IdempotencyKey() key?: string,
  ): Promise<RespondInvitationResponseDto> {
    return this.invitations.respond(actor, token, body.action, key);
  }

  @Post('commitments/:id/invitations/:invitationId/resend')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Resend an invitation email after the 60-second cooldown (Creator only)',
  })
  @ApiParam({ name: 'id', description: 'Commitment UUID' })
  @ApiParam({ name: 'invitationId', description: 'Invitation UUID' })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Client request ID for safe retries',
  })
  @ApiOkResponse({ type: ResendInvitationResponseDto })
  @ApiResponse({ status: 401, type: ApiErrorDto })
  @ApiResponse({ status: 404, type: ApiErrorDto })
  @ApiResponse({ status: 409, type: ApiErrorDto })
  resend(
    @CurrentUser() actor: AuthUser,
    @Param('id', inviteUuidPipe) id: string,
    @Param('invitationId', inviteUuidPipe) invitationId: string,
    @IdempotencyKey() key?: string,
  ): Promise<ResendInvitationResponseDto> {
    return this.invitations.resend(actor, id, invitationId, key);
  }
}
