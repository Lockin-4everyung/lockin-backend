import { Controller, Get, Query, UseInterceptors } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user.decorator';
import { ApiErrorDto } from '../common/api-error.dto';
import { EtagInterceptor } from '../common/interceptors/etag.interceptor';
import { ScheduleResponseDto } from './dto/commitment.dto';
import { ScheduleQueryDto } from './dto/schedule-query.dto';
import { ScheduleQueryService } from './schedule-query.service';

@ApiTags('Schedule')
@ApiBearerAuth()
@Controller('schedule')
export class ScheduleController {
  constructor(private readonly scheduleQueries: ScheduleQueryService) {}

  @Get()
  @UseInterceptors(EtagInterceptor)
  @ApiOperation({ summary: 'List upcoming or historical commitments for the authenticated user' })
  @ApiOkResponse({ type: ScheduleResponseDto })
  @ApiResponse({ status: 304, description: 'Not Modified when If-None-Match matches current ETag' })
  @ApiResponse({ status: 400, type: ApiErrorDto })
  @ApiResponse({ status: 401, type: ApiErrorDto })
  getSchedule(
    @CurrentUser() actor: AuthUser,
    @Query() query: ScheduleQueryDto,
  ): Promise<ScheduleResponseDto> {
    return this.scheduleQueries.getSchedule(actor, query);
  }
}
