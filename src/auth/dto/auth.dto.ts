import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEmail, IsNotEmpty, IsOptional, IsString, Matches, MaxLength } from 'class-validator';

const trimString = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

const normalizeEmail = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toLowerCase() : value;

export class RequestOtpDto {
  @ApiProperty({ example: 'student@hcmut.edu.vn' })
  @Transform(normalizeEmail)
  @IsEmail()
  email!: string;
}

export class VerifyOtpDto {
  @ApiProperty({ example: 'student@hcmut.edu.vn' })
  @Transform(normalizeEmail)
  @IsEmail()
  email!: string;

  @ApiProperty({ example: '123456', description: '6-digit verification code sent by email' })
  @Transform(trimString)
  @IsString()
  @Matches(/^\d{6}$/, { message: 'code must be a 6-digit number' })
  code!: string;

  @ApiPropertyOptional({ example: 'Minh Phan', maxLength: 80 })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  displayName?: string;
}

export class RefreshTokenDto {
  @ApiProperty({ example: 'opaque-refresh-token' })
  @Transform(trimString)
  @IsString()
  @IsNotEmpty()
  refreshToken!: string;
}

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

  @ApiPropertyOptional({ example: 'Minh Phan', nullable: true })
  displayName!: string | null;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;
}

export class OtpRequestedDto {
  @ApiProperty({ example: 'If the email is valid, a verification code has been sent.' })
  message!: string;

  @ApiProperty({ example: 600 })
  expiresInSeconds!: number;
}

export class AuthTokensDto {
  @ApiProperty()
  accessToken!: string;

  @ApiProperty()
  refreshToken!: string;

  @ApiProperty({ example: 900 })
  expiresInSeconds!: number;

  @ApiProperty({ type: UserProfileDto })
  user!: UserProfileDto;
}

export class LogoutResponseDto {
  @ApiProperty({ example: true })
  loggedOut!: true;
}
