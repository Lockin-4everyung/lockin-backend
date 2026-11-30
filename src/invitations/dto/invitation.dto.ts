import { ApiProperty } from '@nestjs/swagger';
import { IsIn, ValidateIf } from 'class-validator';

export class RespondInvitationDto {
  @ApiProperty({ enum: ['accept', 'decline'] })
  @IsIn(['accept', 'decline'])
  action!: 'accept' | 'decline';
}

export class PendingInvitationsQueryDto {
  @ValidateIf((_, value) => value !== undefined)
  @IsIn(['pending'])
  status?: 'pending';
}

export class PendingInvitationDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  inviterName!: string;

  @ApiProperty()
  purpose!: string;

  @ApiProperty({ format: 'date-time' })
  startsAt!: string;

  @ApiProperty({ format: 'date-time' })
  endsAt!: string;

  @ApiProperty()
  displayTimezone!: string;

  @ApiProperty({ format: 'date-time' })
  expiresAt!: string;

  @ApiProperty({ enum: ['pending'] })
  status!: 'pending';
}

export class PendingInvitationsDto {
  @ApiProperty({ format: 'date-time' })
  serverNow!: string;

  @ApiProperty({ type: [PendingInvitationDto] })
  items!: PendingInvitationDto[];
}

export class InvitationPolicyDto {
  @ApiProperty({ format: 'date-time' })
  respondBefore!: string;
}

export class InvitationPreviewDto {
  @ApiProperty()
  inviterName!: string;

  @ApiProperty()
  purpose!: string;

  @ApiProperty({ format: 'date-time' })
  startsAt!: string;

  @ApiProperty({ format: 'date-time' })
  endsAt!: string;

  @ApiProperty()
  displayTimezone!: string;

  @ApiProperty({ type: InvitationPolicyDto })
  policy!: InvitationPolicyDto;
}

export class RespondInvitationResponseDto {
  @ApiProperty({ format: 'uuid' })
  commitmentId!: string;

  @ApiProperty({ enum: ['accepted', 'declined'] })
  response!: 'accepted' | 'declined';

  @ApiProperty({ format: 'date-time' })
  respondedAt!: string;
}

export class ResendInvitationResponseDto {
  @ApiProperty({ example: true })
  sent!: true;
}
