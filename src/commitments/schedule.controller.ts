import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { AuthGuard } from '../auth/auth.guard';
import { AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user.decorator';
import { ApiErrorDto } from '../common/api-error.dto';
import { CommitmentsService } from './commitments.service';
import { ScheduleResponseDto } from './dto/commitment.dto';
import { ScheduleQueryDto } from './dto/schedule-query.dto';

@ApiTags('Schedule')
@ApiBearerAuth()
@UseGuards(AuthGuard)
@Controller('schedule')
export class ScheduleController {
  constructor(private readonly commitments: CommitmentsService) {}

  @Get()
  @ApiOperation({ summary: 'List upcoming or historical commitments for the authenticated user' })
  @ApiOkResponse({ type: ScheduleResponseDto })
  @ApiResponse({ status: 401, type: ApiErrorDto })
  getSchedule(
    @CurrentUser() actor: AuthUser,
    @Query() query: ScheduleQueryDto,
  ): Promise<ScheduleResponseDto> {
    return this.commitments.getSchedule(actor, query);
  }
}
