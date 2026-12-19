import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsEmail,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { IsIanaTimezone } from '../../common/validators/is-iana-timezone.validator';
import { ISO_WITH_TZ, normalizeEmailArray, trimString } from './commitment-transforms';

export class UpdateCommitmentDto {
  @ApiProperty({
    example: 1,
    description: 'Expected current commitment version for optimistic locking',
  })
  @IsInt()
  @Min(1)
  version!: number;

  @ApiPropertyOptional({ example: 'Revise OS Chapters 4 & 5', maxLength: 200 })
  @ValidateIf((_, value) => value !== undefined)
  @Transform(trimString)
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  purpose?: string;

  @ApiPropertyOptional({ example: '2026-12-01T19:30:00+07:00', format: 'date-time' })
  @ValidateIf((_, value) => value !== undefined)
  @IsISO8601({ strict: true })
  @Matches(ISO_WITH_TZ, { message: 'startsAt must include a timezone offset or Z' })
  startsAt?: string;

  @ApiPropertyOptional({ example: '2026-12-01T21:00:00+07:00', format: 'date-time' })
  @ValidateIf((_, value) => value !== undefined)
  @IsISO8601({ strict: true })
  @Matches(ISO_WITH_TZ, { message: 'endsAt must include a timezone offset or Z' })
  endsAt?: string;

  @ApiPropertyOptional({ example: 'Asia/Ho_Chi_Minh', maxLength: 64 })
  @ValidateIf((_, value) => value !== undefined)
  @Transform(trimString)
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  @IsIanaTimezone()
  displayTimezone?: string;

  @ApiPropertyOptional({ type: String, example: '#10B981', maxLength: 32, nullable: true })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  color?: string | null;

  @ApiPropertyOptional({
    type: [String],
    minItems: 1,
    maxItems: 3,
    description:
      'Updated invitee email list (1-3 unique emails). Removed emails are revoked; new emails receive invites.',
  })
  @ValidateIf((_, value) => value !== undefined)
  @Transform(normalizeEmailArray)
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(3)
  @ArrayUnique()
  @IsEmail({}, { each: true })
  inviteeEmails?: string[];
}
