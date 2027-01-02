import type { InvoiceHistoryRow } from "@niho-finance/db";
import { isCalendarDate } from "@niho-finance/ledger";
import { JsonPair } from "@/components/ui/json-pair";
import { displayActor, formatDate, formatDateTime } from "@/lib/format";

/**
 * The operations of the history (18 §9.5): a document's, its receipts' (§15.4) and a 定期請求's
 * (§14.6).
 */
const OPERATIONS: Readonly<Record<string, string>> = {
  "invoice.create": "作成",
  "invoice.update": "変更",
  "invoice.issue": "発行",
  "invoice.approval.submit": "発行申請",
  "invoice.approval.approve": "発行を承認",
  "invoice.approval.return": "発行申請の差戻し",
  "invoice.send": "送付",
  "invoice.page_create": "受取ページの作成",
  "invoice.page_renew": "受取ページの URL の再作成",
  "invoice.page_stop": "受取ページの停止",
  "invoice.page_receipt_request": "受取ページからの領収書の依頼",
  "customer_mail.failed": "メールが届きませんでした",
  "customer_mail.resolve": "メール不達の解消",
  "invoice.mail_attempt": "メール送付の確認",
  "invoice.pay": "入金",
  "invoice.apply_advance": "前受金の充当",
  "invoice.cancel_advance": "充当の取消",
  "invoice.refund": "返金",
  "invoice.cancel_refund": "返金の取消",
  "invoice.cancel_payment": "入金の取消",
  "invoice.void": "無効",
  "invoice.discard": "破棄",
  "document.mail.hold": "送付予約（確認待ち）",
  "document.mail.schedule": "送付予約",
  "document.mail.reschedule": "送付予約の変更",
  "document.mail.cancel": "送付予約の取消",
  "document.mail.finish_schedule": "予約送付の結果",
  "document.attach_for_mail": "添付を追加",
  "document.detach_for_mail": "添付を外す",
  "invoice.attach_pdf": "PDF の保存",
  "invoice.card_link": "支払いページの更新",
  "invoice.skip_card": "カード決済を外す",
  "receipt.issue": "領収書の発行",
  "receipt.attach_pdf": "領収書の PDF の保存",
  "receipt.link": "領収書と取引の紐づけ",
  "receipt.void": "領収書の無効",
  "recurring_invoice.create": "追加",
  "recurring_invoice.update": "編集",
  "recurring_invoice.pause": "停止",
  "recurring_invoice.resume": "再開",
  "recurring_invoice.automation": "自動処理",
};

const GRID =
  "grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-0.5 md:grid-cols-[136px_156px_minmax(0,0.8fr)_minmax(0,1.2fr)]";

function sending(row: InvoiceHistoryRow) {
  if (
    row.action !== "invoice.send" ||
    !row.after ||
    typeof row.after !== "object" ||
    Array.isArray(row.after)
  ) {
    return null;
  }
  return {
    operation: typeof row.after.mailSubject === "string" ? "メールで送付" : "送付を記録",
    subject: typeof row.after.mailSubject === "string" ? row.after.mailSubject : null,
    attachments: Array.isArray(row.after.attachments)
      ? row.after.attachments.filter((item) => typeof item === "string")
      : [],
    recipient:
      typeof row.after.sentTo === "string" && row.after.sentTo
        ? row.after.sentTo
        : "宛先の記録なし",
  };
}

function mailAttemptLabel(row: InvoiceHistoryRow): string | null {
  if (
    row.action !== "invoice.mail_attempt" ||
    !row.after ||
    typeof row.after !== "object" ||
    Array.isArray(row.after)
  ) {
    return null;
  }
  if (typeof row.after.status !== "string") return null;
  switch (row.after.status) {
    case "processing":
      return "送付処理を開始";
    case "failed":
      if (row.after.error === "verified_unsent") return "未送付を確認";
      if (row.after.error === "test_transport") return "開発設定でログに記録";
      return "未送付";
    case "uncertain":
      return "結果確認中";
    default:
      return "メールの送付状況を更新";
  }
}

const AUTOMATION_RESULTS: Record<string, string> = {
  pending: "下書きを作成できません",
  draft: "下書きを作成",
  approval: "発行を申請",
  issued: "発行",
  sent: "送付",
  skipped: "対象外",
};

/** 「2026/11/25 発行」, with the reason when a person has to look at it (18 §14.4). */
function automationResult(row: InvoiceHistoryRow): string | null {
  if (
    row.action !== "recurring_invoice.automation" ||
    !row.after ||
    typeof row.after !== "object" ||
    Array.isArray(row.after)
  ) {
    return null;
  }
  const { date, stage } = row.after;
  if (!isCalendarDate(date) || typeof stage !== "string") return null;
  return `予定日 ${formatDate(date)}・${row.reason ?? AUTOMATION_RESULTS[stage] ?? ""}`;
}

/** 履歴 (18 §9.5): the audit log, oldest first. A row opens to its before / after. */
export function InvoiceHistory({ rows }: { rows: readonly InvoiceHistoryRow[] }) {
  return (
    <section aria-labelledby="invoice-history" className="mt-8">
      <h2 id="invoice-history" className="mb-2 text-[15px] font-extrabold">
        履歴
      </h2>
      {rows.length === 0 ? (
        <p className="text-[13px] text-muted">履歴がありません</p>
      ) : (
        <ul className="overflow-hidden rounded-card border border-border">
          <li
            aria-hidden="true"
            className={`${GRID} hidden bg-surface-2 px-3.5 py-2 text-[11px] font-bold text-muted md:grid`}
          >
            <span>日時</span>
            <span>操作</span>
            <span>実行者</span>
            <span>詳細</span>
          </li>
          {rows
            .filter((row) => !["customer_mail.prepare", "customer_mail.sent"].includes(row.action))
            .map((row) => {
              const sent = sending(row);
              const mail = mailAttemptLabel(row);
              const mailHistory =
                sent &&
                row.after &&
                typeof row.after === "object" &&
                !Array.isArray(row.after) &&
                row.after.attemptStatus === "succeeded";
              return (
                <li key={row.id} className="border-b border-border last:border-b-0">
                  <details>
                    <summary
                      className={`${GRID} cursor-pointer list-none px-3.5 py-2.5 text-[14px] hover:bg-black/[0.02] [&::-webkit-details-marker]:hidden`}
                    >
                      <span className="num text-[13px] text-muted">{formatDateTime(row.at)}</span>
                      <span className="text-right font-bold md:text-left">
                        {sent?.operation ?? OPERATIONS[row.action] ?? "その他"}
                      </span>
                      <span className="truncate text-[13px] text-muted">
                        {displayActor(row.actor)}
                      </span>
                      <span className="text-[13px] break-all">
                        {sent?.recipient ?? mail ?? automationResult(row) ?? row.reason ?? "—"}
                      </span>
                    </summary>
                    <div className="px-3.5 pb-3">
                      {mail ? (
                        <p className="text-sm text-muted">{mail}</p>
                      ) : mailHistory ? (
                        <>
                          <p className="text-sm text-muted">{sent.subject ?? sent.recipient}</p>
                          {sent.attachments.length ? (
                            <p className="text-sm text-muted">添付 {sent.attachments.join("、")}</p>
                          ) : null}
                        </>
                      ) : (
                        <JsonPair before={row.before} after={row.after} />
                      )}
                    </div>
                  </details>
                </li>
              );
            })}
        </ul>
      )}
    </section>
  );
}
