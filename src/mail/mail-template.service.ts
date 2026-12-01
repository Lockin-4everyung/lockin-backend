import { Injectable } from '@nestjs/common';
import { OutgoingMail } from './mail-transport.interface';

@Injectable()
export class MailTemplateService {
  otpVerification(to: string, code: string): OutgoingMail {
    return {
      to,
      subject: 'LockIn verification code',
      text: `Your LockIn verification code is ${code}. It expires in 10 minutes.`,
    };
  }

  studyInvite(params: {
    to: string;
    inviterLabel: string;
    purpose: string;
    startsAt: string;
    endsAt: string;
    displayTimezone: string;
    inviteUrl: string;
  }): OutgoingMail {
    return {
      to: params.to,
      subject: `LockIn study invite from ${params.inviterLabel}`,
      text: `${params.inviterLabel} invited you to "${params.purpose}" (${params.startsAt} - ${params.endsAt}, ${params.displayTimezone}). Open link in LockIn: ${params.inviteUrl}`,
    };
  }

  scheduleUpdated(params: {
    to: string;
    inviterLabel: string;
    purpose: string;
    startsAt: string;
    endsAt: string;
    displayTimezone: string;
  }): OutgoingMail {
    return {
      to: params.to,
      subject: `LockIn session time updated: ${params.purpose}`,
      text: `${params.inviterLabel} updated the schedule for "${params.purpose}" to ${params.startsAt} - ${params.endsAt} (${params.displayTimezone}).`,
    };
  }

  inviteReminder(to: string, inviteUrl: string): OutgoingMail {
    return {
      to,
      subject: 'LockIn study invite reminder',
      text: `Open your LockIn study invitation: ${inviteUrl}`,
    };
  }
}
