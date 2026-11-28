import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

export class ScheduleQueryDto {
  @ApiPropertyOptional({ enum: ['upcoming', 'history', 'all'], default: 'all' })
  @IsOptional()
  @IsIn(['upcoming', 'history', 'all'])
  scope?: 'upcoming' | 'history' | 'all';

  @ApiPropertyOptional({ description: 'Search substring against commitment purpose' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(100)
  q?: string;

  @ApiPropertyOptional({ enum: ['scheduled', 'active', 'ended', 'cancelled'] })
  @IsOptional()
  @IsIn(['scheduled', 'active', 'ended', 'cancelled'])
  status?: 'scheduled' | 'active' | 'ended' | 'cancelled';

  @ApiPropertyOptional({ enum: ['completed', 'left_early', 'unconfirmed', 'not_confirmed'] })
  @IsOptional()
  @IsIn(['completed', 'left_early', 'unconfirmed', 'not_confirmed'])
  filter?: 'completed' | 'left_early' | 'unconfirmed' | 'not_confirmed';
}
