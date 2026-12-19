import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { CheckInSummaryDto, OutcomeSummaryDto } from '../../participation/dto/participation.dto';

export { CheckInSummaryDto, OutcomeSummaryDto };

export type EffectiveCommitmentStatusDto = 'scheduled' | 'active' | 'ended' | 'cancelled';

export class RosterMemberDto {
  @ApiProperty({ format: 'uuid' })
  membershipId!: string;

  @ApiProperty({ format: 'uuid' })
  userId!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  displayName!: string | null;

  @ApiProperty({ enum: ['creator', 'invitee'] })
  role!: 'creator' | 'invitee';

  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true })
  respondedAt!: string | null;

  @ApiPropertyOptional({ type: CheckInSummaryDto, nullable: true })
  checkIn!: CheckInSummaryDto | null;

  @ApiPropertyOptional({ type: OutcomeSummaryDto, nullable: true })
  outcome!: OutcomeSummaryDto | null;
}

export class CreatorInvitationSummaryDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  membershipId!: string;

  @ApiProperty({ example: 'friend@hcmut.edu.vn' })
  targetEmail!: string;

  @ApiProperty({ enum: ['pending', 'accepted', 'declined', 'expired', 'revoked'] })
  effectiveStatus!: 'pending' | 'accepted' | 'declined' | 'expired' | 'revoked';

  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true })
  emailSentAt!: string | null;

  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true })
  lastResentAt!: string | null;

  @ApiProperty({ format: 'date-time' })
  expiresAt!: string;
}

export class CommitmentDetailDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  creatorId!: string;

  @ApiProperty({ example: 'Revise OS Chapter 4 with teammates' })
  purpose!: string;

  @ApiProperty({ format: 'date-time' })
  startsAt!: string;

  @ApiProperty({ format: 'date-time' })
  endsAt!: string;

  @ApiProperty({ example: 'Asia/Ho_Chi_Minh' })
  displayTimezone!: string;

  @ApiPropertyOptional({ type: String, example: '#4F46E5', nullable: true })
  color!: string | null;

  @ApiProperty({ example: 1 })
  version!: number;

  @ApiProperty({ enum: ['scheduled', 'active', 'ended', 'cancelled'] })
  effectiveStatus!: EffectiveCommitmentStatusDto;

  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true })
  scheduleChangedAt!: string | null;

  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true })
  cancelledAt!: string | null;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;

  @ApiProperty({ format: 'date-time' })
  serverNow!: string;

  @ApiProperty({ enum: ['creator', 'invitee'] })
  myRole!: 'creator' | 'invitee';

  @ApiProperty({ type: [RosterMemberDto] })
  roster!: RosterMemberDto[];

  @ApiPropertyOptional({
    type: [CreatorInvitationSummaryDto],
    description: 'Visible only to the commitment creator.',
  })
  invitations?: CreatorInvitationSummaryDto[];

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description:
      'Shared invite link visible only to the creator while session is active before start.',
  })
  inviteUrl?: string | null;
}

export class ScheduleItemDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  creatorId!: string;

  @ApiProperty({
    type: String,
    nullable: true,
    example: 'Minh Phan',
    description: "Creator's display name; null when the creator has not set one.",
  })
  creatorName!: string | null;

  @ApiProperty()
  purpose!: string;

  @ApiProperty({ format: 'date-time' })
  startsAt!: string;

  @ApiProperty({ format: 'date-time' })
  endsAt!: string;

  @ApiProperty()
  displayTimezone!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  color!: string | null;

  @ApiProperty()
  version!: number;

  @ApiProperty({ enum: ['scheduled', 'active', 'ended', 'cancelled'] })
  effectiveStatus!: EffectiveCommitmentStatusDto;

  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true })
  scheduleChangedAt!: string | null;

  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true })
  cancelledAt!: string | null;

  @ApiProperty({ enum: ['creator', 'invitee'] })
  myRole!: 'creator' | 'invitee';

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: 'Number of accepted participants; null when cancelled.',
  })
  acceptedCount!: number | null;

  @ApiPropertyOptional({ type: CheckInSummaryDto, nullable: true })
  myCheckIn!: CheckInSummaryDto | null;

  @ApiPropertyOptional({ type: OutcomeSummaryDto, nullable: true })
  myOutcome!: OutcomeSummaryDto | null;

  @ApiProperty({ enum: ['confirmed', 'not_confirmed', 'pending'] })
  attendanceState!: 'confirmed' | 'not_confirmed' | 'pending';

  @ApiProperty({ enum: ['completed', 'left_early', 'unconfirmed', 'pending'] })
  outcomeState!: 'completed' | 'left_early' | 'unconfirmed' | 'pending';
}

export class ScheduleResponseDto {
  @ApiProperty({ format: 'date-time' })
  serverNow!: string;

  @ApiProperty({ type: [ScheduleItemDto] })
  items!: ScheduleItemDto[];

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  nextCursor!: string | null;
}

export class WithdrawResponseDto {
  @ApiProperty({ format: 'uuid' })
  commitmentId!: string;

  @ApiProperty({ enum: ['declined'] })
  response!: 'declined';

  @ApiProperty({ format: 'date-time' })
  respondedAt!: string;
}
