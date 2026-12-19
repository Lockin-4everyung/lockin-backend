const INVITE_TOKEN_PATH_RE = /(\/invitations\/by-token\/|\/invite\/)([^/?#]+)/gi;

/**
 * Redacts sensitive path tokens (such as invite link tokens) before writing URLs to logs.
 * Covers the API route `/invitations/by-token/<token>` and the public landing page `/invite/<token>`.
 */
export function redactSensitiveUrl(url: string): string {
  return url.replace(INVITE_TOKEN_PATH_RE, '$1[REDACTED]');
}
