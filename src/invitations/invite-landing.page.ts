/** Android application ID of the LockIn mobile client (used in `intent://` links). */
export const LOCKIN_ANDROID_PACKAGE = 'com.lockin4everyung.lockin';

/**
 * Invite tokens are base64url strings (see TokenCryptoService.generateInviteToken).
 * Anything outside this alphabet or length range is rejected before rendering.
 */
const INVITE_TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/;

export function isWellFormedInviteToken(token: unknown): token is string {
  return typeof token === 'string' && INVITE_TOKEN_RE.test(token);
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function appInviteLink(token: string): string {
  return `lockin://invite/${encodeURIComponent(token)}`;
}

export function androidIntentLink(token: string): string {
  return `intent://invite/${encodeURIComponent(token)}#Intent;scheme=lockin;package=${LOCKIN_ANDROID_PACKAGE};end`;
}

const STYLE = `
body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:#F2F2F7;color:#1C1C1E}
main{max-width:28rem;margin:0 auto;padding:3rem 1.25rem;text-align:center}
h1{font-size:1.375rem;margin:0 0 .75rem}
p{line-height:1.5;margin:.75rem 0}
a.button{display:inline-block;margin:1rem 0;padding:.875rem 1.5rem;border-radius:.75rem;background:#0A5FC2;color:#fff;font-weight:600;text-decoration:none}
a.button:hover,a.button:active{background:#084C9C}
code{display:block;margin:.5rem 0;padding:.75rem;border-radius:.5rem;background:#fff;border:1px solid #E1E1E6;word-break:break-all;font-size:.875rem;user-select:all}
small{color:#6C6C70}
`;

function page(title: string, head: string, body: string): string {
  return `<!DOCTYPE html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<title>${escapeHtml(title)}</title>
${head}<style>${STYLE}</style>
</head>
<body>
<main>
${body}
</main>
</body>
</html>
`;
}

/**
 * Renders the public HTTPS landing page for an invite link. It carries no session or
 * account data: only the opaque token, which the signed-in app then resolves.
 */
export function renderInviteLandingPage(token: string, options: { android: boolean }): string {
  const appLink = escapeHtml(appInviteLink(token));
  const buttonLink = options.android ? escapeHtml(androidIntentLink(token)) : appLink;
  return page(
    'Lời mời học nhóm LockIn',
    `<meta http-equiv="refresh" content="0; url=${appLink}">\n`,
    `<h1>Bạn được mời tham gia một buổi học trên LockIn</h1>
<p>Đang mở ứng dụng LockIn…</p>
<a class="button" href="${buttonLink}">Mở trong ứng dụng LockIn</a>
<p>Nếu app không mở, sao chép link này và dán vào ô Dán link mời trong app:</p>
<code>${appLink}</code>
<p><small>Bạn cần đăng nhập bằng đúng email nhận lời mời để xem chi tiết.</small></p>`,
  );
}

export function renderInviteNotFoundPage(): string {
  return page(
    'Link mời không hợp lệ',
    '',
    `<h1>Link mời không hợp lệ</h1>
<p>Link này không đúng định dạng. Hãy kiểm tra lại email mời hoặc nhờ người tạo buổi học gửi lại.</p>`,
  );
}
