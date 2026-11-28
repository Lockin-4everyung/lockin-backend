import { Module } from '@nestjs/common';
import { AuthModule } from './auth/auth.module';
import { CommitmentsModule } from './commitments/commitments.module';
import { CommonModule } from './common/common.module';
import { HealthController } from './health/health.controller';
import { InvitationsController } from './invitations/invitations.controller';
import { InvitationsService } from './invitations/invitations.service';
import { MailModule } from './mail/mail.module';
import { PrismaModule } from './prisma/prisma.module';

@Module({
  imports: [
    PrismaModule,
    CommonModule,
    MailModule,
    AuthModule,
    CommitmentsModule,
  ],
  controllers: [HealthController, InvitationsController],
  providers: [InvitationsService],
})
export class AppModule {}
