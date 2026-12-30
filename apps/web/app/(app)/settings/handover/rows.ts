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
  return "未登録";
}

function doneText(key: HandoverStepKey, facts: Handover["facts"]): string {
  if (key === "handover-journal" && facts.journal)
    return `${formatDate(facts.journal.throughDate)} まで · ${facts.journal.entryCount.toLocaleString("ja-JP")} 件`;
  if (key === "handover-pre-book")
    return `済み · 繰越欠損金${facts.preBook.losses ? ` ${facts.preBook.losses} 件` : "なし"}`;
  return "済み";
}

function stateText({ key, status }: HandoverStep, facts: Handover["facts"]): string {
  switch (status) {
    case "open":
      return openText(key, facts);
    case "waiting":
      return "開始残高の登録が先";
    case "unneeded":
      return key === "handover-pre-book" ? "導入前の期なし" : "残高なし";
    case "skipped":
      return "不要";
    case "done":
      return doneText(key, facts);
  }
}

/** The steps in order: the first one to do has the primary button (10 §3.2). */
export function handoverRows({ facts, steps }: Handover, canManage: boolean): HandoverRow[] {
  const first = steps.find((step) => step.status === "open");
  return steps.map((step) => {
    const opens = step.status === "open" || step.status === "done";
    // Only 管理者 writes these; 経理 brings over 仕訳 and 固定資産.
    const writes = canManage || step.key === "handover-journal" || step.key === "handover-assets";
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
