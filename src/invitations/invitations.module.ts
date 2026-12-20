import { Module } from '@nestjs/common';
import { CommonModule } from '../common/common.module';
import { MailModule } from '../mail/mail.module';
import { InviteLandingController } from './invite-landing.controller';
import { InvitationsController } from './invitations.controller';
import { InvitationsRepository } from './invitations.repository';
import { InvitationsService } from './invitations.service';

@Module({
  imports: [CommonModule, MailModule],
  controllers: [InvitationsController, InviteLandingController],
  providers: [InvitationsRepository, InvitationsService],
})
export class InvitationsModule {}
