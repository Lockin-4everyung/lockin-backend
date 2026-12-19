import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

const trimString = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class UpdateProfileDto {
  @ApiProperty({ example: 'Minh Phan', maxLength: 80 })
  @Transform(trimString)
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  displayName!: string;
}

export class UserProfileDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'student@hcmut.edu.vn' })
  email!: string;

  @ApiPropertyOptional({ type: String, example: 'Minh Phan', nullable: true })
  displayName!: string | null;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;
}
