import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard } from '@nestjs/throttler';
import { AppModule } from '../../src/app.module';
import { configureApp, flattenValidationErrors } from '../../src/app.setup';
import { AuthController } from '../../src/auth/auth.controller';
import { AuthGuard } from '../../src/auth/auth.guard';
import { AuthService } from '../../src/auth/auth.service';
import { CommitmentsController } from '../../src/commitments/commitments.controller';
import { CommitmentsService } from '../../src/commitments/commitments.service';
import { ScheduleController } from '../../src/commitments/schedule.controller';
import { ScheduleQueryService } from '../../src/commitments/schedule-query.service';
import { AppConfigService } from '../../src/config/app-config.service';
import { HealthController } from '../../src/health/health.controller';
import { HealthService } from '../../src/health/health.service';
import { InvitationsController } from '../../src/invitations/invitations.controller';
import { InvitationsService } from '../../src/invitations/invitations.service';
import { MailOutboxService } from '../../src/mail/mail-outbox.service';
import { ParticipationController } from '../../src/participation/participation.controller';
import { ParticipationService } from '../../src/participation/participation.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { UsersController } from '../../src/users/users.controller';
import { UsersService } from '../../src/users/users.service';

describe('NestJS Module DI Wiring & configureApp', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.NODE_ENV = 'test';
    process.env.DATABASE_URL = 'postgresql://lockin:lockin_dev@127.0.0.1:5434/lockin';
    process.env.ENABLE_SWAGGER = 'true';
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('boots AppModule with stubbed Prisma, supports guard overrides, and configures HTTP app', async () => {
    const prismaStub = {
      $connect: jest.fn().mockResolvedValue(undefined),
      $disconnect: jest.fn().mockResolvedValue(undefined),
      $queryRaw: jest.fn().mockResolvedValue([{ '?column?': 1 }]),
    };

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(PrismaService)
      .useValue(prismaStub)
      .overrideProvider(ThrottlerGuard)
      .useValue({ canActivate: () => true })
      .compile();

    const app = moduleRef.createNestApplication<NestExpressApplication>();
    const appConfig = app.get(AppConfigService);
    configureApp(app, appConfig);
    await app.init();

    // Every feature controller and service resolves cleanly from the Nest DI container
    expect(app.get(HealthController)).toBeInstanceOf(HealthController);
    expect(app.get(HealthService)).toBeInstanceOf(HealthService);
    expect(app.get(AuthController)).toBeInstanceOf(AuthController);
    expect(app.get(AuthService)).toBeInstanceOf(AuthService);
    expect(app.get(AuthGuard)).toBeInstanceOf(AuthGuard);
    expect(app.get(UsersController)).toBeInstanceOf(UsersController);
    expect(app.get(UsersService)).toBeInstanceOf(UsersService);
    expect(app.get(CommitmentsController)).toBeInstanceOf(CommitmentsController);
    expect(app.get(CommitmentsService)).toBeInstanceOf(CommitmentsService);
    expect(app.get(ScheduleController)).toBeInstanceOf(ScheduleController);
    expect(app.get(ScheduleQueryService)).toBeInstanceOf(ScheduleQueryService);
    expect(app.get(InvitationsController)).toBeInstanceOf(InvitationsController);
    expect(app.get(InvitationsService)).toBeInstanceOf(InvitationsService);
    expect(app.get(ParticipationController)).toBeInstanceOf(ParticipationController);
    expect(app.get(ParticipationService)).toBeInstanceOf(ParticipationService);
    expect(app.get(MailOutboxService)).toBeInstanceOf(MailOutboxService);

    await app.close();
  });

  it('flattens nested class-validator errors', () => {
    expect(
      flattenValidationErrors([
        {
          property: 'nested',
          constraints: { isString: 'must be string' },
          children: [{ property: 'child', constraints: { isNotEmpty: 'must not be empty' } }],
        },
      ]),
    ).toEqual(['must be string', 'must not be empty']);
    expect(flattenValidationErrors([])).toEqual(['Validation failed']);
  });
});
