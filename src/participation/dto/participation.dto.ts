import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';

export class ReportOutcomeDto {
  @ApiProperty({ enum: ['completed', 'left_early'] })
  @IsIn(['completed', 'left_early'])
  value!: 'completed' | 'left_early';
}
