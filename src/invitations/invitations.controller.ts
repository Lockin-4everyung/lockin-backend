import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOkResponse, ApiProperty, ApiQuery, ApiTags } from '@nestjs/swagger';
import { IsIn, ValidateIf } from 'class-validator';
import { AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user.decorator';
import { IdempotencyKey } from '../common/decorators/idempotency-key.decorator';
import { ErrorCode } from '../common/error-codes';
import { ParseUuidOrNotFoundPipe } from '../common/pipes/parse-uuid-or-not-found.pipe';
import { InvitationsService } from './invitations.service';

class RespondDto {
  @ApiProperty({ enum: ['accept', 'decline'] })
  @IsIn(['accept', 'decline'])
  action!: 'accept' | 'decline';
}

class PendingQueryDto {
  @ValidateIf((_, value) => value !== undefined)
  @IsIn(['pending'])
  status?: 'pending';
}

class PendingInvitationDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() inviterName!: string;
  @ApiProperty() purpose!: string;
  @ApiProperty({ format: 'date-time' }) startsAt!: string;
  @ApiProperty({ format: 'date-time' }) endsAt!: string;
  @ApiProperty() displayTimezone!: string;
  @ApiProperty({ format: 'date-time' }) expiresAt!: string;
  @ApiProperty({ enum: ['pending'] }) status!: 'pending';
}

class PendingInvitationsDto {
  @ApiProperty({ format: 'date-time' }) serverNow!: string;
  @ApiProperty({ type: [PendingInvitationDto] }) items!: PendingInvitationDto[];
}

const inviteUuidPipe = new ParseUuidOrNotFoundPipe(ErrorCode.InviteUnavailable, 'Invitation unavailable');

@ApiTags('Invitations')
@ApiBearerAuth()
@Controller()
export class InvitationsController {
  constructor(private readonly invitations: InvitationsService) {}

  @Get('me/invitations')
  @ApiQuery({ name: 'status', required: false, enum: ['pending'] })
  @ApiOkResponse({ type: PendingInvitationsDto })
  listPending(@CurrentUser() actor: AuthUser, @Query() _query: PendingQueryDto): Promise<PendingInvitationsDto> {
    return this.invitations.listPending(actor);
  }

  @Get('invitations/by-token/:token')
  preview(@CurrentUser() actor: AuthUser, @Param('token') token: string) {
    return this.invitations.preview(actor, token);
  }

  @Post('invitations/by-token/:token/respond')
  @HttpCode(200)
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  respond(
    @CurrentUser() actor: AuthUser,
    @Param('token') token: string,
    @Body() body: RespondDto,
    @IdempotencyKey() key?: string,
  ) {
    return this.invitations.respond(actor, token, body.action, key);
  }

  @Post('commitments/:id/invitations/:invitationId/resend')
  @HttpCode(200)
  resend(
    @CurrentUser() actor: AuthUser,
    @Param('id', inviteUuidPipe) id: string,
    @Param('invitationId', inviteUuidPipe) invitationId: string,
  ) {
    return this.invitations.resend(actor, id, invitationId);
  }
}
