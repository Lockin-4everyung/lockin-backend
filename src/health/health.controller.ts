import { Controller, Get, VERSION_NEUTRAL } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { Public } from '../auth/public.decorator';
import { HealthService, LivenessResponse, ReadinessResponse } from './health.service';

@ApiExcludeController()
@Public()
@SkipThrottle()
@Controller({ path: 'health', version: VERSION_NEUTRAL })
export class HealthController {
  constructor(private readonly healthService: HealthService) {}

  @Get()
  check(): Promise<ReadinessResponse> {
    return this.healthService.readiness();
  }

  @Get('live')
  liveness(): LivenessResponse {
    return this.healthService.liveness();
  }

  @Get('ready')
  readiness(): Promise<ReadinessResponse> {
    return this.healthService.readiness();
  }
}
