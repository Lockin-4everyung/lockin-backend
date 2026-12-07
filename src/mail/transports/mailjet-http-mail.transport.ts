import { MailTransport, OutgoingMail } from '../mail-transport.interface';

export const MAILJET_API_URL = 'https://api.mailjet.com/v3.1/send';
export const MAILJET_HTTP_TIMEOUT_MS = 15_000;

export interface ParsedSender {
  Email: string;
  Name?: string;
}

export function parseMailFrom(fromAddress: string): ParsedSender {
  const trimmed = fromAddress.trim();
  const match = trimmed.match(/^(?:"?([^"<]+?)"?\s*)?<([^>\s]+@[^>\s]+)>$/);
  if (match) {
    const name = match[1]?.trim();
    const email = match[2].trim();
    return name ? { Email: email, Name: name } : { Email: email };
  }
  return { Email: trimmed };
}

interface MailjetSendResponse {
  Messages?: Array<{
    Status?: string;
    Errors?: Array<{ ErrorCode?: string; ErrorMessage?: string }>;
  }>;
  ErrorMessage?: string;
}

export class MailjetHttpMailTransport implements MailTransport {
  private readonly sender: ParsedSender;
  private readonly authHeader: string;

  constructor(
    fromAddress: string,
    private readonly options: { apiKey: string; secretKey: string; apiUrl?: string },
  ) {
    this.sender = parseMailFrom(fromAddress);
    this.authHeader = `Basic ${Buffer.from(`${options.apiKey}:${options.secretKey}`).toString('base64')}`;
  }

  async send(mail: OutgoingMail): Promise<void> {
    const response = await fetch(this.options.apiUrl ?? MAILJET_API_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: this.authHeader,
      },
      body: JSON.stringify({
        Messages: [
          {
            From: this.sender,
            To: [{ Email: mail.to }],
            Subject: mail.subject,
            TextPart: mail.text,
            ...(mail.html ? { HTMLPart: mail.html } : {}),
          },
        ],
      }),
      signal: AbortSignal.timeout(MAILJET_HTTP_TIMEOUT_MS),
    });

    const body = (await response.json().catch(() => null)) as MailjetSendResponse | null;
    if (!response.ok) {
      const msg = body?.ErrorMessage ?? body?.Messages?.[0]?.Errors?.[0]?.ErrorMessage ?? '';
      throw new Error(`Mailjet API HTTP ${response.status}${msg ? `: ${msg}` : ''}`);
    }

    const firstMessage = body?.Messages?.[0];
    if (firstMessage && firstMessage.Status && firstMessage.Status !== 'success') {
      const detail = firstMessage.Errors?.[0]?.ErrorMessage ?? firstMessage.Status;
      throw new Error(`Mailjet delivery rejected: ${detail}`);
    }
  }
}
