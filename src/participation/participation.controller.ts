import { Body, Controller, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user.decorator';
import { ApiErrorDto } from '../common/api-error.dto';
import { IdempotencyKey } from '../common/decorators/idempotency-key.decorator';
import { ParseUuidOrNotFoundPipe } from '../common/pipes/parse-uuid-or-not-found.pipe';
import { CheckInSummaryDto, OutcomeSummaryDto, ReportOutcomeDto } from './dto/participation.dto';
import { ParticipationService } from './participation.service';

const commitmentUuidPipe = new ParseUuidOrNotFoundPipe();

@ApiTags('Participation')
@ApiBearerAuth()
@Controller('commitments/:id')
export class ParticipationController {
  constructor(private readonly participation: ParticipationService) {}

  @Post('check-in')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Confirm attendance during the check-in window [startsAt - 5m, endsAt)',
  })
  @ApiParam({ name: 'id', description: 'Commitment UUID' })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Client request ID for safe retries',
  })
  @ApiOkResponse({ type: CheckInSummaryDto })
  @ApiResponse({ status: 401, type: ApiErrorDto })
  @ApiResponse({ status: 404, type: ApiErrorDto })
  @ApiResponse({ status: 409, type: ApiErrorDto })
  checkIn(
    @CurrentUser() actor: AuthUser,
    @Param('id', commitmentUuidPipe) id: string,
    @IdempotencyKey() key?: string,
  ): Promise<CheckInSummaryDto> {
    return this.participation.checkIn(actor, id, key);
  }

  @Post('outcome')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Self-report session outcome (left_early before end, or completed from end onward)',
  })
  @ApiParam({ name: 'id', description: 'Commitment UUID' })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Client request ID for safe retries',
  })
  @ApiOkResponse({ type: OutcomeSummaryDto })
  @ApiResponse({ status: 400, type: ApiErrorDto })
  @ApiResponse({ status: 401, type: ApiErrorDto })
  @ApiResponse({ status: 404, type: ApiErrorDto })
  @ApiResponse({ status: 409, type: ApiErrorDto })
  reportOutcome(
    @CurrentUser() actor: AuthUser,
    @Param('id', commitmentUuidPipe) id: string,
    @Body() body: ReportOutcomeDto,
    @IdempotencyKey() key?: string,
  ): Promise<OutcomeSummaryDto> {
    return this.participation.reportOutcome(actor, id, body.value, key);
  }
}
