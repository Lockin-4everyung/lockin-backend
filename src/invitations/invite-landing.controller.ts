import { Controller, Get, Headers, HttpStatus, Param, Res, VERSION_NEUTRAL } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Response } from 'express';
import { Public } from '../auth/public.decorator';
import {
  isWellFormedInviteToken,
  renderInviteLandingPage,
  renderInviteNotFoundPage,
} from './invite-landing.page';

/**
 * Public HTTPS landing page for invite links (`GET /invite/:token`, outside `/api/v1`).
 * Mail clients such as Gmail and Zalo do not linkify custom schemes, so invite emails can
 * point here and the page hands the token to the app via `lockin://invite/<token>`.
 * The page never queries the database and shows no session or account data.
 */
@ApiExcludeController()
@Public()
@Controller({ path: 'invite', version: VERSION_NEUTRAL })
export class InviteLandingController {
  @Get(':token')
  open(
    @Param('token') token: string,
    @Headers('user-agent') userAgent: string | undefined,
    @Res() res: Response,
  ): void {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.type('html');
    if (!isWellFormedInviteToken(token)) {
      res.status(HttpStatus.NOT_FOUND).send(renderInviteNotFoundPage());
      return;
    }
    const android = /android/i.test(userAgent ?? '');
    res.status(HttpStatus.OK).send(renderInviteLandingPage(token, { android }));
  }
}
