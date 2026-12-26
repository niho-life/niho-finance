import { canRequestAgain, type DocumentTimestampView, type TimestampState } from "@niho-finance/db";
import { formatDateTime } from "@/lib/format";
import type { TimestampSummary } from "./timestamp-section";

const STATES: Readonly<Record<TimestampState, readonly [string, TimestampSummary["tone"]]>> = {
  waiting: ["依頼待ち", "muted"],
  sent: ["受取待ち", "muted"],
  overdue: ["証明書が届いていません", "warn"],
  unknown: ["依頼が届いたか分かりません", "warn"],
  failed: ["依頼を送れませんでした", "warn"],
  rejected: ["確認できません", "warn"],
  verified: ["確認済み", "ok"],
};

/** The screen's words for a timestamp. `enabled`: whether a request can be sent at all. */
export function timestampSummary(view: DocumentTimestampView, enabled: boolean): TimestampSummary {
  const [status, tone] = STATES[view.state];
  const details: (readonly [string, string])[] = [];
  if (view.stampedAt) details.push(["付与日時", formatDateTime(view.stampedAt)]);
  if (view.checkedAt) details.push(["確認日時", formatDateTime(view.checkedAt)]);
  if (view.expiresAt) details.push(["有効期限", formatDateTime(view.expiresAt)]);
  if (view.authority) details.push(["事業者", view.authority]);
  if (!view.stampedAt && view.requestedAt) {
    details.push(["依頼日時", formatDateTime(view.requestedAt)]);
  }
  return {
    status,
    tone,
    problem: view.problem,
    details,
    hasCertificate: view.certificate !== null,
    canRequestAgain: enabled && canRequestAgain(view.state),
  };
}
