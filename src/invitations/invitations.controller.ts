import { Body, Controller, Get, Headers, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsIn } from 'class-validator';
import { AuthGuard } from '../auth/auth.guard';
import { AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user.decorator';
import { InvitationsService } from './invitations.service';

class RespondDto {
  @ApiProperty({ enum: ['accept', 'decline'] })
  @IsIn(['accept', 'decline'])
  action!: 'accept' | 'decline';
}

@ApiTags('Invitations')
@ApiBearerAuth()
@UseGuards(AuthGuard)
@Controller()
export class InvitationsController {
  constructor(private readonly invitations: InvitationsService) {}

  @Get('invitations/by-token/:token')
  preview(@CurrentUser() actor: AuthUser, @Param('token') token: string) {
    return this.invitations.preview(actor, token);
  }

  @Post('invitations/by-token/:token/respond')
  @HttpCode(200)
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  respond(@CurrentUser() actor: AuthUser, @Param('token') token: string,
    @Body() body: RespondDto, @Headers('idempotency-key') key?: string) {
    return this.invitations.respond(actor, token, body.action, key);
  }

  @Post('commitments/:id/invitations/:invitationId/resend')
  @HttpCode(200)
  resend(@CurrentUser() actor: AuthUser, @Param('id') id: string, @Param('invitationId') invitationId: string) {
    return this.invitations.resend(actor, id, invitationId);
  }
}
