import Link from "next/link";
import type { ActionItem } from "@niho-finance/db";
import { daysBetween, INVOICE_DOC_TYPE_LABELS, type CalendarDate } from "@niho-finance/ledger";
import { NavIcon, type NavIconName } from "@/components/app-shell/icons";
import { ButtonLink } from "@/components/ui/button";
import type { ReactNode, KeyboardEvent } from "react";
import { shortDateParts, signedAmount } from "./row-format";
const KIND_LABELS: Record<ActionItem["kind"], [string, NavIconName]> = {
  statement: ["明細", "statements"],
  document: ["証憑", "documents"],
  receivedInvoice: ["受領請求書", "invoices"],
  deposit: ["入金", "receivables"],
  invoice: ["請求書", "invoices"],
  payment: ["支払", "payables"],
  deadline: ["期限", "calendar"],
  problem: ["要確認", "settings"],
  waiting: ["申請", "documents"],
  comment: ["コメント", "statements"],
};

const GRID =
  "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-3.5 py-3 lg:grid-cols-[6.5rem_minmax(0,1.65fr)_8rem_minmax(0,1.1fr)_13rem]";
export const TAG =
  "max-w-full rounded-md border px-1.5 py-0.5 text-[11px] leading-tight font-semibold break-words";
const TONES = {
  ok: "border-transparent bg-primary-soft text-primary-ink",
  warn: "border-transparent bg-warn-soft text-warn",
  danger: "border-transparent bg-danger-soft text-danger",
};
export function ActionRow({
  item,
  today,
  thisYear,
  mode,
  workHref,
  rememberReturn,
  children,
  issue,
  current,
  rowRefs,
  setSelected,
  onKeyDown,
}: {
  item: ActionItem;
  today: CalendarDate;
  thisYear: number;
  mode?: string;
  workHref?: string;
  rememberReturn: (item: ActionItem) => void;
  children: ReactNode;
  issue?: string | null;
  current?: string;
  rowRefs: { current: Map<string, HTMLLIElement> };
  setSelected: (key: string) => void;
  onKeyDown: (event: KeyboardEvent<HTMLLIElement>) => void;
}) {
  const [kind, icon] = KIND_LABELS[item.kind];
  const documentType = item.salesDocumentType;
  const kindLabel = documentType
    ? documentType === "receipt"
      ? "領収書"
      : INVOICE_DOC_TYPE_LABELS[documentType]
    : kind;
  const date = item.dueDate ?? item.date;
  const display = date ? shortDateParts(date, thisYear) : null;
  const due = item.dueDate ? daysBetween(today, item.dueDate) : null;
  const dueText =
    due === null ? null : due < 0 ? `${-due} 日超過` : due === 0 ? "本日が期日" : `あと ${due} 日`;
  const statusTone =
    due !== null && due < 0 ? "danger" : (item.tone ?? (due !== null && due <= 7 ? "warn" : null));
  const amount = item.amount ?? null;
  return (
    <li
      key={item.key}
      ref={(element) => {
        if (element) rowRefs.current.set(item.key, element);
        else rowRefs.current.delete(item.key);
      }}
      tabIndex={current === item.key ? 0 : -1}
      onFocus={() => setSelected(item.key)}
      onKeyDown={onKeyDown}
      className={`${GRID} focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary ${current === item.key ? "bg-surface-2" : ""}`}
    >
      <div className="min-w-0 lg:contents">
        <div className="mb-1 flex min-w-0 items-center gap-1.5 text-[12px] text-muted lg:mb-0">
          <span
            className={`grid size-7 shrink-0 place-items-center rounded-lg ${statusTone ? TONES[statusTone] : "bg-track"}`}
          >
            <NavIcon
              name={
                item.kind === "statement" && item.documentId
                  ? "link"
                  : item.kind === "problem"
                    ? "warning"
                    : icon
              }
              className="size-4"
            />
          </span>
          <span>
            <span
              className={`num lg:block ${item.estimated?.date ? "border-b border-dotted border-current" : ""}`}
              title={item.estimated?.date ? "読み取りの推定" : undefined}
            >
              {display?.year ? (
                <>
                  <span className="text-[11px] lg:block">{display.year}</span>
                  <span className="lg:hidden">/</span>
                </>
              ) : null}
              {display?.monthDay ?? "—"}
            </span>
            <span className="ml-1 lg:ml-0">{kindLabel}</span>
          </span>
        </div>
        <div className="min-w-0 break-words">
          <p className="text-[14px] font-semibold">
            {item.calendarId && workHref ? (
              <Link
                href={workHref}
                onNavigate={() => rememberReturn(item)}
                className="underline underline-offset-2"
              >
                {item.title}
              </Link>
            ) : (
              item.title
            )}
          </p>
          <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[12px] text-muted">
            {(mode === "transfer" && item.status === "証憑なし") ||
            (mode === "transfer" && item.status === "入金") ? null : (
              <span
                className={`${TAG} ${statusTone ? TONES[statusTone] : "border-border bg-track text-muted"}`}
              >
                {item.status}
              </span>
            )}
            {dueText ? <span>{dueText}</span> : null}
            {item.partner && item.partner !== item.title ? (
              <span
                className={item.estimated?.partner ? "border-b border-dotted border-current" : ""}
                title={item.estimated?.partner ? "読み取りの推定" : undefined}
              >
                {item.partner}
              </span>
            ) : null}
            {item.detail ? <span>{item.detail}</span> : null}
          </div>
          {item.canRecordReceipt && workHref ? (
            <ButtonLink
              href={workHref}
              size="sm"
              variant="ghost"
              className="mt-1 px-0"
              onNavigate={() => rememberReturn(item)}
            >
              証憑を確認
            </ButtonLink>
          ) : null}
        </div>
      </div>
      <span
        className={`num self-start text-right text-[14px] font-semibold lg:self-auto ${amount === null && !item.foreignAmount ? "text-muted" : ""} ${item.estimated?.amount ? "border-b border-dotted border-current" : ""}`}
        title={item.estimated?.amount ? "読み取りの推定" : undefined}
      >
        {amount !== null
          ? signedAmount(amount)
          : item.foreignAmount
            ? `${item.foreignAmount.currency} ${item.foreignAmount.amount}`
            : "—"}
      </span>
      {children}
      {issue ? (
        <p role="alert" className="col-span-full text-[13px] text-danger">
          {issue}
        </p>
      ) : null}
    </li>
  );
}
