import { Controller, Get, VERSION_NEUTRAL } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { Public } from '../auth/public.decorator';
import { PrismaService } from '../prisma/prisma.service';

@ApiExcludeController()
@Public()
@SkipThrottle()
@Controller({ path: 'health', version: VERSION_NEUTRAL })
export class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  async check(): Promise<{ status: string; db: string; serverNow: string }> {
    return this.readiness();
  }

  @Get('live')
  liveness(): { status: string; serverNow: string } {
    return {
      status: 'ok',
      serverNow: new Date().toISOString(),
    };
  }

  @Get('ready')
  async readiness(): Promise<{ status: string; db: string; serverNow: string }> {
    await this.prisma.$queryRaw`SELECT 1`;
    return {
      status: 'ok',
      db: 'up',
      serverNow: new Date().toISOString(),
    };
  }
}
