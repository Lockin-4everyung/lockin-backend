import { Body, Controller, HttpCode, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOkResponse, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsIn } from 'class-validator';
import { AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user.decorator';
import { CheckInSummaryDto, OutcomeSummaryDto } from '../commitments/dto/commitment.dto';
import { IdempotencyKey } from '../common/decorators/idempotency-key.decorator';
import { ParseUuidOrNotFoundPipe } from '../common/pipes/parse-uuid-or-not-found.pipe';
import { ParticipationService } from './participation.service';

class ReportOutcomeDto {
  @ApiProperty({ enum: ['completed', 'left_early'] })
  @IsIn(['completed', 'left_early'])
  value!: 'completed' | 'left_early';
}

@ApiTags('Participation')
@ApiBearerAuth()
@Controller('commitments/:id')
export class ParticipationController {
  constructor(private readonly participation: ParticipationService) {}

  @Post('check-in')
  @HttpCode(200)
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiOkResponse({ type: CheckInSummaryDto })
  checkIn(
    @CurrentUser() actor: AuthUser,
    @Param('id', new ParseUuidOrNotFoundPipe()) id: string,
    @IdempotencyKey() key?: string,
  ) {
    return this.participation.checkIn(actor, id, key);
  }

  @Post('outcome')
  @HttpCode(200)
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiOkResponse({ type: OutcomeSummaryDto })
  reportOutcome(
    @CurrentUser() actor: AuthUser,
    @Param('id', new ParseUuidOrNotFoundPipe()) id: string,
    @Body() body: ReportOutcomeDto,
    @IdempotencyKey() key?: string,
  ) {
    return this.participation.reportOutcome(actor, id, body.value, key);
  }
}
