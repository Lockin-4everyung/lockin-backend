import { Response } from 'express';
import { InviteLandingController } from '../../src/invitations/invite-landing.controller';
import {
  androidIntentLink,
  appInviteLink,
  escapeHtml,
  isWellFormedInviteToken,
  renderInviteLandingPage,
  renderInviteNotFoundPage,
} from '../../src/invitations/invite-landing.page';
import { TokenCryptoService } from '../../src/common/token-crypto.service';
import { AppConfigService } from '../../src/config/app-config.service';

interface FakeResponse {
  headers: Record<string, string>;
  statusCode: number;
  body: string;
  contentType: string;
  setHeader: jest.Mock;
  type: jest.Mock;
  status: jest.Mock;
  send: jest.Mock;
}

function createResponse(): FakeResponse {
  const res: FakeResponse = {
    headers: {} as Record<string, string>,
    statusCode: 0,
    body: '',
    contentType: '',
    setHeader: jest.fn((name: string, value: string) => {
      res.headers[name.toLowerCase()] = value;
    }),
    type: jest.fn((value: string): FakeResponse => {
      res.contentType = value;
      return res;
    }),
    status: jest.fn((code: number): FakeResponse => {
      res.statusCode = code;
      return res;
    }),
    send: jest.fn((body: string): FakeResponse => {
      res.body = body;
      return res;
    }),
  };
  return res;
}

describe('Invite landing page (GET /invite/:token)', () => {
  const tokenCrypto = new TokenCryptoService({
    inviteTokenSecret: 'unit-test-secret-key-at-least-32-chars!!',
    inviteLinkBaseUrl: 'https://api.example.test/invite',
  } as AppConfigService);
  const token = tokenCrypto.generateInviteToken();
  const controller = new InviteLandingController();

  it('accepts generated base64url tokens and rejects unsafe or malformed ones', () => {
    expect(isWellFormedInviteToken(token)).toBe(true);
    expect(isWellFormedInviteToken('short')).toBe(false);
    expect(isWellFormedInviteToken('a'.repeat(129))).toBe(false);
    expect(isWellFormedInviteToken('<script>alert(1)</script>xxxxxxxx')).toBe(false);
    expect(isWellFormedInviteToken('abc"def\'ghi<jkl>mnop')).toBe(false);
    expect(isWellFormedInviteToken('abcdefghijklmnop%2F')).toBe(false);
    expect(isWellFormedInviteToken(undefined)).toBe(false);
  });

  it('builds the https invite URL that routes to this page', () => {
    expect(tokenCrypto.buildInviteUrl(token)).toBe(`https://api.example.test/invite/${token}`);
  });

  it('escapes HTML metacharacters', () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe(
      '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;',
    );
  });

  it('renders an app hand-off page with meta refresh, button and copyable link', () => {
    const html = renderInviteLandingPage(token, { android: false });
    expect(html).toContain('<html lang="vi">');
    expect(html).toContain(`<meta http-equiv="refresh" content="0; url=lockin://invite/${token}">`);
    expect(html).toContain(`<a class="button" href="lockin://invite/${token}">Mở trong ứng dụng LockIn</a>`);
    expect(html).toContain('Nếu app không mở, sao chép link này và dán vào ô Dán link mời trong app');
    expect(html).toContain(`<code>lockin://invite/${token}</code>`);
    expect(html).toContain('<meta name="robots" content="noindex, nofollow">');
    expect(html).not.toMatch(/<script/i);
    expect(appInviteLink(token)).toBe(`lockin://invite/${token}`);
  });

  it('uses an Android intent URL for the button on Android', () => {
    const html = renderInviteLandingPage(token, { android: true });
    const intent = androidIntentLink(token);
    expect(intent).toBe(
      `intent://invite/${token}#Intent;scheme=lockin;package=com.lockin4everyung.lockin;end`,
    );
    expect(html).toContain(`<a class="button" href="${intent}">`);
    expect(html).toContain(`content="0; url=lockin://invite/${token}"`);
  });

  it('serves 200 HTML for a well-formed token without leaking session data', () => {
    const res = createResponse();
    controller.open(token, 'Mozilla/5.0 (Linux; Android 14; Pixel 8)', res as unknown as Response);
    expect(res.statusCode).toBe(200);
    expect(res.contentType).toBe('html');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-robots-tag']).toBe('noindex, nofollow');
    expect(res.body).toContain(androidIntentLink(token));
    expect(res.body).not.toMatch(/@|purpose|startsAt/);

    const desktop = createResponse();
    controller.open(token, undefined, desktop as unknown as Response);
    expect(desktop.statusCode).toBe(200);
    expect(desktop.body).not.toContain('intent://');
  });

  it('serves a 404 HTML page for malformed tokens without echoing them', () => {
    const bad = '<img src=x onerror=alert(1)>';
    const res = createResponse();
    controller.open(bad, 'Android', res as unknown as Response);
    expect(res.statusCode).toBe(404);
    expect(res.contentType).toBe('html');
    expect(res.body).toBe(renderInviteNotFoundPage());
    expect(res.body).not.toContain('onerror');
    expect(res.body).not.toContain('lockin://');
  });
});
