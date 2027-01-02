"use client";

import { displayDate, getTaxCategory } from "@niho-finance/ledger";
import Link from "next/link";
import { useState, useTransition, type KeyboardEvent, type Ref } from "react";
import { shortDateParts } from "../../actions/row-format";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import type { ActionError } from "@/lib/action-types";
import { entryNo } from "@/lib/format";
import { applyNihoAppCorrectionAction } from "../actions";
import { RowMenu, type MenuItem } from "./row-menu";
import {
  accountReason,
  amountOf,
  CHIP_ERROR_FIELDS,
  PRIMARY_LABELS,
  ROW_ERROR_LABELS,
  shortDate,
  primaryPlan,
  settlesImmediately,
  signedAmount,
  type ChipField,
  type ClientStatementRow,
  type Lookups,
  type RowDraft,
} from "./model";

/** What a row asks the list to do (the list owns the drafts, the dialogs and the server calls). */
export interface RowHandlers {
  onKeyDown: (event: KeyboardEvent<HTMLDivElement>, row: ClientStatementRow) => void;
  onFocusRow: (row: ClientStatementRow) => void;
  onPrimary: (row: ClientStatementRow) => void;
  onSecondary: (row: ClientStatementRow) => void;
  onChip: (row: ClientStatementRow, field: ChipField) => void;
  onTransferChip: (row: ClientStatementRow) => void;
  /** 証憑 of the line (「…」 and the 「証憑なし」 chip). */
  onDocuments: (row: ClientStatementRow) => void;
  onNihoAppMatch: (row: ClientStatementRow) => void;
  onToggle: (row: ClientStatementRow) => void;
  onSalesDetail: (row: ClientStatementRow) => void;
  menuItems: (row: ClientStatementRow) => MenuItem[];
}

type ChipTone = "rule" | "guess" | "edited" | "empty";

function chipClass(tone: ChipTone, invalid: boolean): string {
  return [
    "inline-flex min-h-7 max-w-full items-center gap-1 rounded-full border px-2.5 text-left text-[12px] wrap-anywhere",
    tone === "rule" || tone === "edited" ? "border-solid" : "border-dashed",
    tone === "empty" ? "text-muted" : "text-text",
    invalid ? "border-danger" : tone === "empty" ? "border-border-2" : "border-muted-2",
  ].join(" ");
}

function Chip({
  name,
  value,
  emptyLabel,
  reason,
  tone,
  invalid,
  onClick,
}: {
  /** 科目 / 税区分 / 取引先 / セグメント / 振替. */
  name: string;
  value: string | null;
  emptyLabel: string;
  reason?: string;
  tone: ChipTone;
  invalid: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={reason}
      aria-label={value ? `${name}: ${value}（変更）${reason ? ` ${reason}` : ""}` : emptyLabel}
      aria-invalid={invalid || undefined}
      className={`${chipClass(value ? tone : "empty", invalid)} hover:bg-surface-2`}
    >
      {value ?? emptyLabel}
    </button>
  );
}

function toneOf(source: string | null | undefined, edited: boolean, sameAsSuggestion: boolean) {
  if (edited && !sameAsSuggestion) return "edited";
  return source === "rule" ? "rule" : "guess";
}

/** 「証憑なし」 (15 §3): an outflow without a document; it opens the line's 証憑. */
function NoDocumentChip({ row, handlers }: { row: ClientStatementRow; handlers: RowHandlers }) {
  return (
    <button
      type="button"
      onClick={() => handlers.onDocuments(row)}
      aria-label="証憑なし（証憑を紐づける）"
      className="inline-flex min-h-6 shrink-0 items-center rounded-full bg-warn-soft px-2 text-[11px] font-bold whitespace-nowrap text-warn hover:brightness-95"
    >
      証憑なし
    </button>
  );
}

/** The chips of a pending row (15 §3–§4). */
function PendingChips({
  row,
  draft,
  lookups,
  showSegments,
  thisYear,
  error,
  handlers,
  dealName,
}: {
  row: ClientStatementRow;
  dealName?: string | undefined;
  draft: RowDraft;
  lookups: Lookups;
  showSegments: boolean;
  thisYear: number;
  error: ActionError | null;
  handlers: RowHandlers;
}) {
  const suggestion = row.suggestion;
  const sources = suggestion?.sources;
  const invalid = (field: ChipField) => Boolean(error?.fieldErrors[CHIP_ERROR_FIELDS[field]]);
  const chips = [];
  if (draft.mode === "transfer") {
    const candidate = row.candidates.find(
      (item) => `${item.kind}:${item.id}` === draft.counterpart,
    );
    const walletId = candidate?.walletId ?? draft.transferToWalletId;
    const wallet = lookups.wallets.get(walletId)?.name ?? "相手の口座";
    const value = candidate
      ? `${wallet} ${shortDate(candidate.date, thisYear)} ${signedAmount(candidate.amount)}`
      : wallet;
    const tone = draft.edited ? "edited" : sources?.transfer === "rule" ? "rule" : "guess";
    chips.push(
      <button
        key="transfer"
        type="button"
        onClick={() => handlers.onTransferChip(row)}
        aria-label={`振替: ${value}（変更）`}
        aria-invalid={Boolean(error?.fieldErrors.counterpart) || undefined}
        className={`${chipClass(tone, Boolean(error?.fieldErrors.counterpart))} hover:bg-surface-2`}
      >
        振替 → {value}
      </button>,
    );
  } else if (draft.mode === "ignore") {
    chips.push(
      <span key="ignore" className={chipClass(sources ? "rule" : "guess", false)}>
        {draft.ignoredReason ? `無視（${draft.ignoredReason}）` : "無視"}
      </span>,
    );
  } else if (
    !draft.edited &&
    (suggestion?.splitTemplate || (row.cardRefund?.lines.length ?? 0) > 1)
  ) {
    chips.push(
      <button
        type="button"
        key="split"
        className={`${chipClass("rule", false)} ${row.cardRefund ? "min-h-11" : ""}`}
        onClick={() => handlers.onPrimary(row)}
      >
        分割: {suggestion?.splitTemplate?.name ?? "売上の取消"}
      </button>,
    );
  } else {
    const same = (key: "accountId" | "taxCategoryCode" | "partnerId" | "segmentId") =>
      (suggestion?.[key] ?? "") === draft[key];
    const account = lookups.accounts.get(draft.accountId);
    chips.push(
      <Chip
        key="account"
        name="科目"
        reason={accountReason(row, draft)}
        value={account ? account.name : null}
        emptyLabel="科目を選ぶ"
        tone={toneOf(sources?.account, draft.edited, same("accountId"))}
        invalid={invalid("account")}
        onClick={() => handlers.onChip(row, "account")}
      />,
      <Chip
        key="tax"
        name="税区分"
        value={lookups.taxCategories.get(draft.taxCategoryCode) ?? null}
        emptyLabel="税区分を選ぶ"
        tone={toneOf(sources?.taxCategory, draft.edited, same("taxCategoryCode"))}
        invalid={invalid("taxCategory")}
        onClick={() => handlers.onChip(row, "taxCategory")}
      />,
      <Chip
        key="partner"
        name="取引先"
        value={lookups.partners.get(draft.partnerId) ?? null}
        emptyLabel="取引先なし"
        tone={toneOf(sources?.partner, draft.edited, same("partnerId"))}
        invalid={invalid("partner")}
        onClick={() => handlers.onChip(row, "partner")}
      />,
    );
    if (showSegments)
      chips.push(
        <Chip
          key="segment"
          name="セグメント"
          value={lookups.segments.get(draft.segmentId) ?? null}
          emptyLabel="セグメントを選ぶ"
          tone={toneOf(sources?.segment, draft.edited, same("segmentId"))}
          invalid={invalid("segment")}
          onClick={() => handlers.onChip(row, "segment")}
        />,
      );
  }
  if (dealName && draft.mode === "register")
    chips.push(
      <span key="deal" className={chipClass("edited", false)}>
        案件 {dealName}
      </span>,
    );
  if (amountOf(row) < 0n && !row.hasDocument) {
    chips.push(<NoDocumentChip key="document" row={row} handlers={handlers} />);
  }
  // 出どころ of the 定期取引 stage (21-cashflow §10.6): 「定期取引 家賃」 while the chips are its.
  if (row.recurring && suggestion?.source === "recurring" && !draft.edited) {
    chips.push(
      <span
        key="recurring"
        className="inline-flex min-h-7 shrink-0 items-center text-[12px] whitespace-nowrap text-muted"
      >
        定期取引 {row.recurring.name}
      </span>,
    );
  }
  return <>{chips}</>;
}

/** 「科目: セグメントを選んでください」: the server's problems of the last attempt, under the chips. */
function RowErrors({ error, stored }: { error: ActionError | null; stored: string | null }) {
  const messages: string[] = [];
  if (error) {
    const fields = Object.entries(error.fieldErrors);
    if (fields.length === 0) messages.push(error.error);
    for (const [field, message] of fields) {
      const label = ROW_ERROR_LABELS[field];
      messages.push(label ? `${label}: ${message}` : message);
    }
  } else if (stored) {
    messages.push(`自動登録できませんでした: ${stored}`);
  }
  if (messages.length === 0) return null;
  return (
    <div role="alert" className="mt-1 text-[12px] leading-snug font-bold text-danger">
      {[...new Set(messages)].map((message) => (
        <p key={message}>{message}</p>
      ))}
    </div>
  );
}

function NihoAppCorrectionPreview({ row }: { row: ClientStatementRow }) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  const correction = row.nihoAppCorrection;
  if (!correction || !row.entry) return null;
  const { replacement, reversalDate, version } = correction;
  const canConfirm =
    row.status === "registered" &&
    row.entry.ownsEntry &&
    reversalDate &&
    (!replacement || replacement.entryDate);
  const label = replacement ? "訂正を登録" : "取消を登録";
  const tax = replacement?.taxCategoryCode
    ? getTaxCategory(replacement.taxCategoryCode)?.name
    : null;
  return (
    <details className="w-full min-w-0 text-[13px]">
      <summary className="cursor-pointer font-bold">訂正あり</summary>
      <div className="mt-1 space-y-1 pl-4 text-muted">
        <p>
          反対仕訳候補 {reversalDate ? displayDate(reversalDate) : "会計期間を確認"} ·{" "}
          {signedAmount(-amountOf(row))} 円
        </p>
        {replacement ? (
          <p>
            新しい仕訳候補{" "}
            {replacement.entryDate ? displayDate(replacement.entryDate) : "会計期間を確認"}
            {" · "}
            {signedAmount(BigInt(replacement.amount))} 円 · {replacement.description}
            {replacement.walletName ? ` · ${replacement.walletName}` : ""}
            {tax ? ` · ${tax}` : ""}
          </p>
        ) : (
          <p>NIHO アプリで取り消されています</p>
        )}
        {canConfirm ? (
          <Button
            size="sm"
            onClick={() => {
              setError(null);
              setOpen(true);
            }}
          >
            {label}
          </Button>
        ) : (
          <Link
            className="font-bold underline underline-offset-4"
            href={`/entries/${row.entry.id}`}
          >
            元の仕訳を確認
          </Link>
        )}
        <ConfirmDialog
          open={open}
          title={label}
          confirmLabel={label}
          pending={pending}
          error={error}
          onCancel={() => setOpen(false)}
          onConfirm={() =>
            startTransition(async () => {
              const result = await applyNihoAppCorrectionAction(row.id, version);
              if (result.ok) {
                setOpen(false);
                toast("NIHO アプリの訂正を反映しました");
              } else setError(result.error);
            })
          }
        >
          <p>
            {entryNo(row.entry.no)} の反対仕訳 {signedAmount(-amountOf(row))} 円を登録します。
          </p>
          {replacement ? (
            <p>訂正後の仕訳 {signedAmount(replacement.amount)} 円も登録します。</p>
          ) : null}
        </ConfirmDialog>
      </div>
    </details>
  );
}

/** The result of a settled row (15 §3): 「No. 12 · 地代家賃」 / 「無視（理由）」 and its notes. */
function SettledResult({ row, handlers }: { row: ClientStatementRow; handlers: RowHandlers }) {
  const entry = row.entry;
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[13px]">
      {row.status === "ignored" ? (
        <span>{row.ignoredReason ? `無視（${row.ignoredReason}）` : "無視"}</span>
      ) : entry ? (
        <Link
          href={`/entries/${entry.id}`}
          className="font-bold underline-offset-4 hover:underline"
        >
          {entryNo(entry.no)}
          {entry.summary ? ` · ${entry.summary}` : ""}
        </Link>
      ) : (
        <span className="text-muted">仕訳なし</span>
      )}
      {entry?.status === "voided" ? (
        <span className="text-[12px] text-muted">
          {entry.replacedByNo ? `→ ${entryNo(entry.replacedByNo)} に訂正` : "取消済み"}
        </span>
      ) : null}
      <NihoAppCorrectionPreview row={row} />
      {row.autoPosted ? <span className="text-[12px] text-muted">ルールで自動登録</span> : null}
      {row.status === "registered" && amountOf(row) < 0n && !row.hasDocument ? (
        <NoDocumentChip row={row} handlers={handlers} />
      ) : null}
    </span>
  );
}

export function StatementRowView({
  row,
  draft,
  lookups,
  showSegments,
  thisYear,
  current,
  selected,
  error,
  rowRef,
  handlers,
  dealName,
}: {
  row: ClientStatementRow;
  dealName?: string | undefined;
  /** `null` for settled rows. */
  draft: RowDraft | null;
  lookups: Lookups;
  showSegments: boolean;
  thisYear: number;
  /** The row that takes Tab (roving tabindex). */
  current: boolean;
  selected: boolean;
  error: ActionError | null;
  rowRef: Ref<HTMLDivElement>;
  handlers: RowHandlers;
}) {
  const pending = row.status === "pending" && draft !== null;
  const date = shortDate(row.txnDate, thisYear);
  const { year, monthDay } = shortDateParts(row.txnDate, thisYear);
  const primary = draft ? (amountOf(row) === 0n ? "ignore" : draft.mode) : null;
  const sourceCategory = row.nihoAppHint?.categoryName;
  const sourceTaxCode = row.nihoAppHint?.taxCategoryCode;
  const sourceTax = sourceTaxCode ? getTaxCategory(sourceTaxCode)?.name : null;
  const where = [date, row.descriptionRaw, sourceCategory, signedAmount(row.amount)]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      ref={rowRef}
      role="row"
      tabIndex={current ? 0 : -1}
      data-row-id={row.id}
      onKeyDown={(event) => handlers.onKeyDown(event, row)}
      onFocus={() => handlers.onFocusRow(row)}
      className={`statement-row ${pending ? "" : "is-settled"} ${selected ? "bg-primary-soft/60" : ""}`}
    >
      <span role="cell" data-area="sel" className="flex min-h-7 items-center">
        {!row.nihoAppSales ? (
          <input
            type="checkbox"
            checked={selected}
            aria-label={`選択: ${where}`}
            onChange={() => handlers.onToggle(row)}
            className="size-4 cursor-pointer accent-[var(--primary)]"
          />
        ) : null}
      </span>
      <span role="cell" data-area="date" className="num text-[13px] leading-tight text-muted">
        {year ? <span className="block text-[11px] text-muted">{year}</span> : null}
        {monthDay}
      </span>
      <span role="cell" data-area="desc" className="min-w-0">
        <span className="block break-words">
          <span className="num mr-2 text-[12px] text-muted lg:hidden">{date}</span>
          {row.descriptionRaw}
        </span>
        {sourceCategory || sourceTax ? (
          <span className="block text-[12px] text-muted">
            {[sourceCategory, sourceTax].filter(Boolean).join(" · ")}
          </span>
        ) : null}
        <span className="block text-[12px] text-muted">
          {row.walletActive ? row.walletName : `${row.walletName}（無効）`}
          {row.counterpartyRaw ? ` · 振込人: ${row.counterpartyRaw}` : ""}
        </span>
        {row.note ? (
          <span className="block text-[12px] break-words text-muted">メモ: {row.note}</span>
        ) : null}
        {pending && (row.nihoAppBankMatch || row.nihoAppBankCandidates?.length) ? (
          <button
            type="button"
            className="text-[12px] text-primary underline underline-offset-2"
            onClick={() => handlers.onNihoAppMatch(row)}
          >
            {row.nihoAppBankMatch === "matched"
              ? "NIHO アプリの紐づけを確認"
              : row.nihoAppBankMatch
                ? "訂正あり · NIHO アプリの取引を確認"
                : "NIHO アプリの候補を確認"}
          </button>
        ) : !pending && row.nihoAppBankMatch && row.nihoAppBankMatch !== "matched" ? (
          <span className="block text-[12px] text-danger">訂正あり · NIHO アプリの取引を確認</span>
        ) : null}
      </span>
      <span role="cell" data-area="amount" className="num text-right whitespace-nowrap">
        {signedAmount(row.amount)}
      </span>
      <div className="statement-foot">
        <span role="cell" data-area="chips" className="max-w-full min-w-0 grow">
          {pending && row.nihoAppSales ? null : pending && draft ? (
            <>
              <span className="-my-1 flex flex-wrap gap-1.5 py-1">
                <PendingChips
                  row={row}
                  draft={draft}
                  lookups={lookups}
                  showSegments={showSegments}
                  thisYear={thisYear}
                  error={error}
                  handlers={handlers}
                  dealName={dealName}
                />
              </span>
              <RowErrors error={error} stored={row.error} />
            </>
          ) : (
            <>
              <SettledResult row={row} handlers={handlers} />
              <RowErrors error={error} stored={null} />
            </>
          )}
        </span>
        <span
          role="cell"
          data-area="actions"
          className="ml-auto flex shrink-0 items-center justify-end gap-1"
        >
          {row.nihoAppSales ? (
            <Button size="sm" variant="secondary" onClick={() => handlers.onSalesDetail(row)}>
              内訳を確認
            </Button>
          ) : pending && primary ? (
            <>
              <Button
                size="sm"
                variant={
                  draft && settlesImmediately(primaryPlan(row, draft, lookups))
                    ? "primary"
                    : "secondary"
                }
                onClick={() => handlers.onPrimary(row)}
              >
                {PRIMARY_LABELS[primary]}
              </Button>
              <Button size="sm" variant="secondary" onClick={() => handlers.onSecondary(row)}>
                {primary === "ignore" ? "登録" : "無視"}
              </Button>
            </>
          ) : null}
          <RowMenu label={`操作: ${where}`} items={handlers.menuItems(row)} />
        </span>
      </div>
    </div>
  );
}
