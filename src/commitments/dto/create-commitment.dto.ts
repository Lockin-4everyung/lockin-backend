import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsEmail,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';
import { IsIanaTimezone } from '../../common/validators/is-iana-timezone.validator';

const trimString = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

const normalizeEmailArray = ({ value }: { value: unknown }) =>
  Array.isArray(value)
    ? value.map((item) => (typeof item === 'string' ? item.trim().toLowerCase() : item))
    : value;

const ISO_WITH_TZ = /(Z|[+-]\d{2}:\d{2})$/;

export class CreateCommitmentDto {
  @ApiProperty({ example: 'Revise OS Chapter 4 together', maxLength: 200 })
  @Transform(trimString)
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  purpose!: string;

  @ApiProperty({ example: '2026-12-01T19:00:00+07:00', format: 'date-time' })
  @IsISO8601({ strict: true })
  @Matches(ISO_WITH_TZ, { message: 'startsAt must include a timezone offset or Z' })
  startsAt!: string;

  @ApiProperty({ example: '2026-12-01T20:30:00+07:00', format: 'date-time' })
  @IsISO8601({ strict: true })
  @Matches(ISO_WITH_TZ, { message: 'endsAt must include a timezone offset or Z' })
  endsAt!: string;

  @ApiProperty({ example: 'Asia/Ho_Chi_Minh', maxLength: 64 })
  @Transform(trimString)
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  @IsIanaTimezone()
  displayTimezone!: string;

  @ApiPropertyOptional({ example: '#4F46E5', maxLength: 32 })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  color?: string;

  @ApiProperty({
    type: [String],
    example: ['friend1@hcmut.edu.vn', 'friend2@hcmut.edu.vn'],
    minItems: 1,
    maxItems: 3,
  })
  @Transform(normalizeEmailArray)
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(3)
  @ArrayUnique()
  @IsEmail({}, { each: true })
  inviteeEmails!: string[];
}
