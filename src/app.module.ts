import { ExecutionContext, Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, Reflector } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AuthGuard } from './auth/auth.guard';
import { AuthModule } from './auth/auth.module';
import { CommitmentsModule } from './commitments/commitments.module';
import { ROUTE_THROTTLE_LIMIT_KEY } from './common/decorators/route-throttle-limit.decorator';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { RequestContextInterceptor } from './common/interceptors/request-context.interceptor';
import { AppConfigModule } from './config/app-config.module';
import { AppConfigService } from './config/app-config.service';
import { HealthModule } from './health/health.module';
import { InvitationsModule } from './invitations/invitations.module';
import { ParticipationModule } from './participation/participation.module';
import { PrismaModule } from './prisma/prisma.module';
import { UsersModule } from './users/users.module';

@Module({
  imports: [
    AppConfigModule,
    ThrottlerModule.forRootAsync({
      inject: [AppConfigService, Reflector],
      useFactory: (config: AppConfigService, reflector: Reflector) => ({
        throttlers: [
          {
            ttl: config.throttleTtlMs,
            limit: (context: ExecutionContext) => {
              const routeCap = reflector.getAllAndOverride<number>(ROUTE_THROTTLE_LIMIT_KEY, [
                context.getHandler(),
                context.getClass(),
              ]);
              return routeCap ? Math.min(config.throttleLimit, routeCap) : config.throttleLimit;
            },
          },
        ],
      }),
    }),
    PrismaModule,
    HealthModule,
    AuthModule,
    UsersModule,
    CommitmentsModule,
    InvitationsModule,
    ParticipationModule,
  ],
  providers: [
    ThrottlerGuard,
    { provide: APP_GUARD, useExisting: ThrottlerGuard },
    { provide: APP_GUARD, useExisting: AuthGuard },
    { provide: APP_INTERCEPTOR, useClass: RequestContextInterceptor },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
})
export class AppModule {}
