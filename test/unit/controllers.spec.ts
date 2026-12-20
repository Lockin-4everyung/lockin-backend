import { AuthController } from '../../src/auth/auth.controller';
import { AuthService } from '../../src/auth/auth.service';
import { AuthUser } from '../../src/auth/auth.types';
import { CommitmentsController } from '../../src/commitments/commitments.controller';
import { CommitmentsService } from '../../src/commitments/commitments.service';
import { ScheduleQueryService } from '../../src/commitments/schedule-query.service';
import { ScheduleController } from '../../src/commitments/schedule.controller';
import { InvitationsController } from '../../src/invitations/invitations.controller';
import { InvitationsService } from '../../src/invitations/invitations.service';
import { ParticipationController } from '../../src/participation/participation.controller';
import { ParticipationService } from '../../src/participation/participation.service';
import { UsersController } from '../../src/users/users.controller';
import { UsersService } from '../../src/users/users.service';

describe('HTTP Controllers delegation', () => {
  const actor: AuthUser = { userId: 'u1', email: 'u1@hcmut.edu.vn' };

  it('delegates AuthController routes to AuthService', async () => {
    const authService = {
      requestOtp: jest.fn().mockResolvedValue({ message: 'ok', expiresInSeconds: 600 }),
      verifyOtp: jest.fn().mockResolvedValue({ accessToken: 'a', refreshToken: 'r' }),
      refresh: jest.fn().mockResolvedValue({ accessToken: 'a2', refreshToken: 'r2' }),
      logout: jest.fn().mockResolvedValue({ loggedOut: true }),
    } as unknown as AuthService;

    const ctrl = new AuthController(authService);
    await ctrl.requestOtp({ email: actor.email });
    await ctrl.verifyOtp({ email: actor.email, code: '123456', displayName: 'Minh' });
    await ctrl.refresh({ refreshToken: 'r' });
    await ctrl.logout(actor, { refreshToken: 'r2' });

    expect(authService.requestOtp).toHaveBeenCalledWith(actor.email);
    expect(authService.verifyOtp).toHaveBeenCalledWith(actor.email, '123456', 'Minh');
    expect(authService.refresh).toHaveBeenCalledWith('r');
    expect(authService.logout).toHaveBeenCalledWith(actor.userId, 'r2');
  });

  it('delegates UsersController routes to UsersService', async () => {
    const usersService = {
      getProfile: jest.fn().mockResolvedValue({ id: actor.userId }),
      updateDisplayName: jest.fn().mockResolvedValue({ id: actor.userId, displayName: 'New' }),
    } as unknown as UsersService;

    const ctrl = new UsersController(usersService);
    await ctrl.getMe(actor);
    await ctrl.updateMe(actor, { displayName: 'New' });

    expect(usersService.getProfile).toHaveBeenCalledWith(actor.userId);
    expect(usersService.updateDisplayName).toHaveBeenCalledWith(actor.userId, 'New');
  });

  it('delegates CommitmentsController & ScheduleController routes', async () => {
    const commitmentsService = {
      create: jest.fn().mockResolvedValue({ id: 'c1' }),
      findOne: jest.fn().mockResolvedValue({ id: 'c1' }),
      update: jest.fn().mockResolvedValue({ id: 'c1' }),
      cancel: jest.fn().mockResolvedValue({ id: 'c1' }),
      withdrawAfterChange: jest.fn().mockResolvedValue({ commitmentId: 'c1', response: 'declined' }),
    } as unknown as CommitmentsService;
    const scheduleService = {
      getSchedule: jest.fn().mockResolvedValue({ items: [], nextCursor: null }),
    } as unknown as ScheduleQueryService;

    const cCtrl = new CommitmentsController(commitmentsService);
    const sCtrl = new ScheduleController(scheduleService);

    await cCtrl.create(actor, { purpose: 'OS' } as never, 'idem-1');
    await cCtrl.findOne(actor, 'c1');
    await cCtrl.update(actor, 'c1', { version: 1 }, 'idem-2');
    await cCtrl.cancel(actor, 'c1', 'idem-3');
    await cCtrl.withdraw(actor, 'c1', 'idem-4');
    await sCtrl.getSchedule(actor, { scope: 'upcoming' });

    expect(commitmentsService.create).toHaveBeenCalledWith(actor, { purpose: 'OS' }, 'idem-1');
    expect(commitmentsService.findOne).toHaveBeenCalledWith(actor, 'c1');
    expect(commitmentsService.update).toHaveBeenCalledWith(actor, 'c1', { version: 1 }, 'idem-2');
    expect(commitmentsService.cancel).toHaveBeenCalledWith(actor, 'c1', 'idem-3');
    expect(commitmentsService.withdrawAfterChange).toHaveBeenCalledWith(actor, 'c1', 'idem-4');
    expect(scheduleService.getSchedule).toHaveBeenCalledWith(actor, { scope: 'upcoming' });
  });

  it('delegates InvitationsController & ParticipationController routes', async () => {
    const invitationsService = {
      listPending: jest.fn().mockResolvedValue({ items: [] }),
      preview: jest.fn().mockResolvedValue({ purpose: 'OS' }),
      respond: jest.fn().mockResolvedValue({ response: 'accepted' }),
      previewById: jest.fn().mockResolvedValue({ purpose: 'OS' }),
      respondById: jest.fn().mockResolvedValue({ response: 'declined' }),
      resend: jest.fn().mockResolvedValue({ sent: true }),
    } as unknown as InvitationsService;
    const participationService = {
      checkIn: jest.fn().mockResolvedValue({ classification: 'on_time' }),
      reportOutcome: jest.fn().mockResolvedValue({ value: 'completed' }),
    } as unknown as ParticipationService;

    const iCtrl = new InvitationsController(invitationsService);
    const pCtrl = new ParticipationController(participationService);

    await iCtrl.listPending(actor, { status: 'pending' });
    await iCtrl.preview(actor, 'tok');
    await iCtrl.respond(actor, 'tok', { action: 'accept' }, 'idem-5');
    await iCtrl.previewById(actor, 'inv-1');
    await iCtrl.respondById(actor, 'inv-1', { action: 'decline' }, 'idem-by-id');
    await iCtrl.resend(actor, 'c1', 'inv-1', 'idem-resend');
    await pCtrl.checkIn(actor, 'c1', 'idem-6');
    await pCtrl.reportOutcome(actor, 'c1', { value: 'completed' }, 'idem-7');

    expect(invitationsService.listPending).toHaveBeenCalledWith(actor);
    expect(invitationsService.preview).toHaveBeenCalledWith(actor, 'tok');
    expect(invitationsService.respond).toHaveBeenCalledWith(actor, 'tok', 'accept', 'idem-5');
    expect(invitationsService.previewById).toHaveBeenCalledWith(actor, 'inv-1');
    expect(invitationsService.respondById).toHaveBeenCalledWith(actor, 'inv-1', 'decline', 'idem-by-id');
    expect(invitationsService.resend).toHaveBeenCalledWith(actor, 'c1', 'inv-1', 'idem-resend');
    expect(participationService.checkIn).toHaveBeenCalledWith(actor, 'c1', 'idem-6');
    expect(participationService.reportOutcome).toHaveBeenCalledWith(actor, 'c1', 'completed', 'idem-7');
  });
});
