import type { Handover, HandoverStep, HandoverStepKey } from "@niho-finance/db";
import { formatDate, formatYenDisplay } from "@/lib/format";

/** A step as the page shows it, as plain values. */
export interface HandoverRow {
  key: HandoverStepKey;
  title: string;
  state: string;
  status: HandoverStep["status"];
  /** `null`: nothing to open yet, or nothing to bring over. */
  link: { href: string; label: string; primary: boolean } | null;
}

function openText(key: HandoverStepKey, facts: Handover["facts"]): string {
  if (key === "handover-trades") return `残り ${formatYenDisplay(facts.trades.remaining)} 円`;
  if (key === "handover-assets") return "台帳と開始残高に差額";
  if (key === "handover-pre-book")
    return `${facts.preBook.missing.map((no) => `第 ${no} 期`).join("・")}の売上が未登録`;
  if (key === "handover-payroll" && facts.payroll) return `${facts.payroll.missing} 人が未登録`;
  return "未登録";
}

function doneText(key: HandoverStepKey, facts: Handover["facts"]): string {
  if (key === "handover-journal" && facts.journal)
    return `${formatDate(facts.journal.throughDate)} まで · ${facts.journal.entryCount.toLocaleString("ja-JP")} 件`;
  if (key === "handover-pre-book")
    return `済み · 繰越欠損金${facts.preBook.losses ? ` ${facts.preBook.losses} 件` : "なし"}`;
  if (key === "handover-payroll" && facts.payroll) return `済み · ${facts.payroll.registered} 人`;
  return "済み";
}

/** What an `unneeded` step has nothing of. */
const UNNEEDED_TEXT: Partial<Record<HandoverStepKey, string>> = {
  "handover-pre-book": "導入前の期なし",
  "handover-payroll": "対象の給与なし",
};

function stateText({ key, status }: HandoverStep, facts: Handover["facts"]): string {
  switch (status) {
    case "open":
      return openText(key, facts);
    case "waiting":
      return "開始残高の登録が先";
    case "unneeded":
      return UNNEEDED_TEXT[key] ?? "残高なし";
    case "skipped":
      return "不要";
    case "done":
      return doneText(key, facts);
  }
}

/** The steps in order: the first one to do has the primary button (10 §3.2). */
export function handoverRows(
  { facts, steps }: Handover,
  { canManage, payrollDetail }: { canManage: boolean; payrollDetail: boolean },
): HandoverRow[] {
  const first = steps.find((step) => step.status === "open");
  return steps.map((step) => {
    const payroll = step.key === "handover-payroll";
    const opens = (step.status === "open" || step.status === "done") && (payrollDetail || !payroll);
    // Only 管理者 writes the rest; 経理 brings over 仕訳 and 固定資産, and 給与 when allowed to see it.
    const writes =
      canManage || payroll || step.key === "handover-journal" || step.key === "handover-assets";
    return {
      key: step.key,
      title: step.title,
      state: stateText(step, facts),
      status: step.status,
      link: opens
        ? {
            href: step.href,
            label: step.status === "open" && writes ? step.cta : "見る",
            primary: step === first && writes,
          }
        : null,
    };
  });
}
