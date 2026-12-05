import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';

export class ReportOutcomeDto {
  @ApiProperty({ enum: ['completed', 'left_early'] })
  @IsIn(['completed', 'left_early'])
  value!: 'completed' | 'left_early';
}

export class CheckInSummaryDto {
  @ApiProperty({ format: 'date-time' })
  confirmedAt!: string;

  @ApiProperty({ enum: ['on_time', 'late'] })
  classification!: 'on_time' | 'late';
}

export class OutcomeSummaryDto {
  @ApiProperty({ enum: ['completed', 'left_early'] })
  value!: 'completed' | 'left_early';

  @ApiProperty({ format: 'date-time' })
  reportedAt!: string;
}
