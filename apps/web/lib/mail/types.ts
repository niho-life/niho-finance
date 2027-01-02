import type { MailFailure, MailPurpose } from "@niho-finance/db";
import type { AppEnv } from "../env";

export interface MailAttachment {
  filename: string;
  content: Buffer | string;
  contentType?: string;
}

export interface MailMessage {
  purpose?: MailPurpose;
  /** Defaults to `NIHO_FINANCE_MAIL_TO`. */
  to?: string[];
  cc?: string[];
  replyTo?: string;
  headers?: Record<string, string>;
  /** The display name in brackets is put in front, unless `prefixSubject` is `false`. */
  subject: string;
  /**
   * `false` sends the subject as it is: mail to customers (請求書の送付, 18-invoicing §11), where
   * the internal prefix would read oddly. Defaults to `true` (notices to the owner).
   */
  prefixSubject?: boolean;
  /** Plain text (no HTML). */
  text: string;
  attachments?: MailAttachment[];
  /** A retry decision is needed for this message, including partial delivery. */
  trackDelivery?: boolean;
}

export type MailTransport = "log" | "smtp";

export type MailDeliveryFailure = "before_smtp" | "smtp_rejected" | "smtp_unknown";

export type MailResult =
  | { ok: true; transport: MailTransport; messageId: string | null }
  | {
      ok: false;
      error: string;
      category?: MailFailure | "stopped";
      deliveryFailure?: MailDeliveryFailure;
    };

export type MailCheckResult =
  | { ok: true; transport: MailTransport }
  | { ok: false; error: string; category?: MailFailure | "stopped" };

/** What sending reads from the environment (`appEnv()`); tests pass their own. */
export type MailEnv = Pick<
  AppEnv,
  | "NIHO_FINANCE_MAIL"
  | "NIHO_FINANCE_MAIL_FROM"
  | "NIHO_FINANCE_MAIL_TO"
  | "NIHO_FINANCE_SMTP_HOST"
  | "NIHO_FINANCE_SMTP_PORT"
  | "NIHO_FINANCE_SMTP_USER"
  | "NIHO_FINANCE_SMTP_PASSWORD"
>;
