import { Module } from '@nestjs/common';
import { CommonModule } from '../common/common.module';
import { MailModule } from '../mail/mail.module';
import { CommitmentsController } from './commitments.controller';
import { CommitmentsMapper } from './commitments.mapper';
import { CommitmentsRepository } from './commitments.repository';
import { CommitmentsService } from './commitments.service';
import { ScheduleController } from './schedule.controller';
import { ScheduleQueryService } from './schedule-query.service';

@Module({
  imports: [CommonModule, MailModule],
  controllers: [CommitmentsController, ScheduleController],
  providers: [
    CommitmentsRepository,
    CommitmentsMapper,
    CommitmentsService,
    ScheduleQueryService,
  ],
  exports: [CommitmentsService, ScheduleQueryService],
})
export class CommitmentsModule {}
