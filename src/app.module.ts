import { Module } from '@nestjs/common';
import { AuthModule } from './auth/auth.module';
import { CommitmentsModule } from './commitments/commitments.module';
import { CommonModule } from './common/common.module';
import { AppConfigModule } from './config/app-config.module';
import { HealthController } from './health/health.controller';
import { InvitationsController } from './invitations/invitations.controller';
import { InvitationsService } from './invitations/invitations.service';
import { MailModule } from './mail/mail.module';
import { ParticipationController } from './participation/participation.controller';
import { ParticipationService } from './participation/participation.service';
import { PrismaModule } from './prisma/prisma.module';

@Module({
  imports: [
    AppConfigModule,
    PrismaModule,
    CommonModule,
    MailModule,
    AuthModule,
    CommitmentsModule,
  ],
  controllers: [HealthController, InvitationsController, ParticipationController],
  providers: [InvitationsService, ParticipationService],
})
export class AppModule {}
