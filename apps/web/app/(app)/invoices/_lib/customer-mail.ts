import {
  customerReplyTo,
  finishCustomerDelivery,
  isCommitted,
  startCustomerDelivery,
  type Db,
  type DocumentMailTarget,
} from "@niho-finance/db";
import { appEnv } from "@/lib/env";
import { logEvent } from "@/lib/log";
import { sendMail, type MailMessage } from "@/lib/mail";

/** The reservation has committed. Tracking failures must never change the SMTP outcome. */
export async function sendCustomerMail(
  db: Db,
  target: DocumentMailTarget,
  mail: MailMessage & { to: string[] },
  actor: string,
  deliveryId?: string,
) {
  if (!isCommitted(db))
    return {
      ok: false,
      error: "送付の予約を確認してください",
      deliveryFailure: "before_smtp",
    } as const;
  const smtp = appEnv().NIHO_FINANCE_MAIL === "smtp";
  const replyTo = await customerReplyTo(db).catch(() => null);
  const id = smtp
    ? await startCustomerDelivery(db, target, mail, { actor }, deliveryId).catch(() => {
        logEvent("ERROR", "customer_mail.prepare_failed", { count: 1 });
        return null;
      })
    : null;
  const result = await sendMail({
    ...mail,
    prefixSubject: false,
    trackDelivery: true,
    ...(replyTo ? { replyTo } : {}),
    ...(id ? { headers: { "X-Delivery-Id": id } } : {}),
  });
  if (result.ok && result.transport === "smtp") {
    await finishCustomerDelivery(db, target, id, result.messageId, { actor }).catch(() => {
      logEvent("ERROR", "customer_mail.record_failed", { count: 1 });
    });
  }
  return result;
}
