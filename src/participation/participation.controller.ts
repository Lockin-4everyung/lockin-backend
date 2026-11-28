import { Body, Controller, Headers, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOkResponse, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsIn } from 'class-validator';
import { AuthGuard } from '../auth/auth.guard';
import { AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user.decorator';
import { CheckInSummaryDto, OutcomeSummaryDto } from '../commitments/dto/commitment.dto';
import { ParticipationService } from './participation.service';

class ReportOutcomeDto {
  @ApiProperty({ enum: ['completed', 'left_early'] })
  @IsIn(['completed', 'left_early'])
  value!: 'completed' | 'left_early';
}

@ApiTags('Participation')
@ApiBearerAuth()
@UseGuards(AuthGuard)
@Controller('commitments/:id')
export class ParticipationController {
  constructor(private readonly participation: ParticipationService) {}

  @Post('check-in')
  @HttpCode(200)
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiOkResponse({ type: CheckInSummaryDto })
  checkIn(@CurrentUser() actor: AuthUser, @Param('id') id: string, @Headers('idempotency-key') key?: string) {
    return this.participation.checkIn(actor, id, key);
  }

  @Post('outcome')
  @HttpCode(200)
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiOkResponse({ type: OutcomeSummaryDto })
  reportOutcome(@CurrentUser() actor: AuthUser, @Param('id') id: string,
    @Body() body: ReportOutcomeDto, @Headers('idempotency-key') key?: string) {
    return this.participation.reportOutcome(actor, id, body.value, key);
  }
}
