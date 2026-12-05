import {
  BeforeApplicationShutdown,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

export interface LivenessResponse {
  status: 'ok';
  serverNow: string;
}

export interface ReadinessResponse {
  status: 'ok';
  db: 'up';
  serverNow: string;
}

@Injectable()
export class HealthService implements BeforeApplicationShutdown {
  private readonly logger = new Logger(HealthService.name);
  private shuttingDown = false;

  constructor(private readonly prisma: PrismaService) {}

  beforeApplicationShutdown(): void {
    this.shuttingDown = true;
  }

  liveness(): LivenessResponse {
    return {
      status: 'ok',
      serverNow: new Date().toISOString(),
    };
  }

  async readiness(): Promise<ReadinessResponse> {
    if (this.shuttingDown) {
      throw new ServiceUnavailableException('Service is shutting down');
    }

    try {
      await this.prisma.$queryRaw`SELECT 1`;
    } catch (error) {
      this.logger.warn(
        `Readiness check failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw new ServiceUnavailableException('Database unavailable');
    }

    return {
      status: 'ok',
      db: 'up',
      serverNow: new Date().toISOString(),
    };
  }
}
