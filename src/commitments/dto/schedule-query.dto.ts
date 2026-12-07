import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';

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

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Opaque cursor (commitment ID) for pagination',
  })
  @IsOptional()
  @IsUUID()
  cursor?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}
