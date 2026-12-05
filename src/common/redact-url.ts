const INVITE_TOKEN_PATH_RE = /(\/invitations\/by-token\/)([^/?#]+)/gi;

/**
 * Redacts sensitive path tokens (such as invite link tokens) before writing URLs to logs.
 */
export function redactSensitiveUrl(url: string): string {
  return url.replace(INVITE_TOKEN_PATH_RE, '$1[REDACTED]');
}
