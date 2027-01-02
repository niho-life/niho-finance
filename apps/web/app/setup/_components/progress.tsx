import type { SetupProgress } from "@niho-finance/db";
import Link from "next/link";
import { isReachable, stepHref, wizardSteps, type WizardStep } from "../steps";

/**
 * 1 会社情報 → 2 会計期間 → 3 勘定科目 → 4 口座 → 5 開始仕訳 → 完了. Steps that can be opened are links
 * (going back shows what was saved); on phones only the step on screen is named.
 */
export function SetupProgressBar({
  current,
  progress,
  moving,
}: {
  current: WizardStep;
  progress: SetupProgress;
  moving?: boolean;
}) {
  const steps = wizardSteps()
    .filter((item) => !progress.booksOff || !["accounts", "opening"].includes(item.step))
    .map((item) =>
      progress.booksOff && item.step === "fiscal_year"
        ? { ...item, label: "消費税" }
        : moving && item.step === "opening"
          ? { ...item, label: "開始残高" }
          : item,
    );
  const index = steps.findIndex((item) => item.step === current);
  const currentItem = steps[index];
  return (
    <nav aria-label="初期設定の進み具合">
      <p className="mb-2 text-[12px] font-bold text-muted md:hidden">
        {current === "complete"
          ? "完了"
          : `${index + 1} / ${steps.length - 1} ${currentItem?.label ?? ""}`}
      </p>
      <ol className={progress.booksOff ? "grid grid-cols-4 gap-1.5" : "grid grid-cols-6 gap-1.5"}>
        {steps.map((item, position) => {
          const done = item.step === "complete" ? false : progress.done[item.step];
          const isCurrent = item.step === current;
          const reachable = isReachable(item.step, progress);
          const bar = isCurrent ? "bg-primary" : done ? "bg-accent" : "bg-track";
          const label = (
            <>
              <span className={`block h-1.5 rounded-full ${bar}`} aria-hidden="true" />
              <span
                className={`mt-1.5 hidden text-[12px] md:block ${
                  isCurrent ? "font-extrabold text-text" : done ? "text-text" : "text-muted"
                }`}
              >
                {item.step === "complete" ? item.label : `${position + 1} ${item.label}`}
              </span>
              <span className="sr-only">
                {isCurrent ? "（いまのステップ）" : done ? "（済み）" : ""}
              </span>
            </>
          );
          return (
            <li key={item.step} className="min-w-0">
              {reachable && !isCurrent ? (
                <Link href={stepHref(item.step)} className="block rounded hover:opacity-80">
                  {label}
                </Link>
              ) : (
                <span aria-current={isCurrent ? "step" : undefined} className="block">
                  {label}
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
