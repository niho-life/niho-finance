"use client";

import { useBooks } from "@/components/app-shell/books-context";
import type { ActionItem } from "@niho-finance/db";
import { daysBetween, INVOICE_DOC_TYPE_LABELS, type CalendarDate } from "@niho-finance/ledger";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { NavIcon, type NavIconName } from "@/components/app-shell/icons";
import { Button, ButtonLink } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { actionWorkHref, type ActionQuery } from "@/lib/action-center-view";
import type { ActionError, ActionResult } from "@/lib/action-types";
import { completeCalendarItemAction } from "../calendar/actions";
import {
  ignoreStatementAction,
  registerStatementAction,
  reopenStatementAction,
  transferStatementAction,
  type SettledStatement,
} from "../statements/actions";
import {
  accountReason,
  buildLookups,
  initialDraft,
  primaryPlan,
  registerInput,
  ruleIdOf,
  shortDate,
  signedAmount,
  transferInput,
  type ClientStatementRow,
  type RowDraft,
  type StatementOptions,
} from "../statements/_components/model";
import {
  EditDialog,
  IgnoreDialog,
  NoteDialog,
  TransferDialog,
} from "../statements/_components/row-dialogs";
import { RowMenu } from "../statements/_components/row-menu";
import { SplitDialog } from "../statements/_components/split-dialog";
import { RuleSheet } from "../settings/rules/rule-sheet";
import { emptyRuleValues } from "../settings/rules/rule-values";
import { StatementDocumentsSheet } from "../statements/_components/statement-documents";
import {
  UndoBar,
  undoGroup,
  skippedUndoMessage,
  type UndoState,
} from "../statements/_components/undo-bar";
import { EvidenceReview } from "./evidence-review";

const KIND_LABELS: Record<ActionItem["kind"], [string, NavIconName]> = {
  statement: ["明細", "statements"],
  document: ["証憑", "documents"],
  receivedInvoice: ["受領請求書", "invoices"],
  deposit: ["入金", "receivables"],
  invoice: ["請求書", "invoices"],
  payment: ["支払", "payables"],
  deadline: ["期限", "calendar"],
  problem: ["要確認", "settings"],
  waiting: ["経費", "documents"],
  comment: ["コメント", "statements"],
};

const GRID =
  "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-3.5 py-3 lg:grid-cols-[minmax(5.75rem,auto)_minmax(0,1.65fr)_auto_minmax(0,1.1fr)_minmax(7rem,auto)]";
const TAG =
  "max-w-full rounded-md border px-1.5 py-0.5 text-[11px] leading-tight font-semibold break-words";
const TONES = {
  ok: "border-transparent bg-primary-soft text-primary-ink",
  warn: "border-transparent bg-warn-soft text-warn",
  danger: "border-transparent bg-danger-soft text-danger",
};
const UNCERTAIN = "処理結果を確認できません。画面を読み直して状態を確認してください";
const SHORTCUTS = [
  ["↑ / ↓", "行を移動"],
  ["Enter", "主な操作"],
  ["E", "開いて編集"],
  ["W", "明細を待つ"],
  ["I", "無視"],
  ["Z", "直前の登録を取り消す"],
] as const;

type StatementDialog = {
  kind: "edit" | "transfer" | "evidence" | "documents" | "ignore" | "note" | "split" | "rule";
  row: ClientStatementRow;
  item: ActionItem;
};

const PAYMENTS = [
  { method: "cash", label: "現金" },
  { method: "owner", label: "役員立替" },
  { method: "company", label: "明細を待つ" },
] as const;

function receiptPaymentHref(item: ActionItem, method: (typeof PAYMENTS)[number]["method"]) {
  return `/record?type=expense&document=${item.documentId}&payment=${method}`;
}

export function ActionList({
  rows,
  statements,
  options,
  today,
  thisYear,
  initialItem,
  query,
  nextPageItem,
  previousPageItem,
  empty,
}: {
  rows: readonly ActionItem[];
  statements: readonly ClientStatementRow[];
  options: StatementOptions | null;
  today: CalendarDate;
  thisYear: number;
  initialItem: string;
  query: ActionQuery;
  nextPageItem: string;
  previousPageItem: string;
  empty: ReactNode;
}) {
  const router = useRouter();
  const toast = useToast();
  const [selected, setSelected] = useState(initialItem);
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const [errors, setErrors] = useState<Record<string, ActionError>>({});
  const [drafts, setDrafts] = useState<Record<string, RowDraft>>({});
  const [dialog, setDialog] = useState<StatementDialog | null>(null);
  const [undo, setUndo] = useState<UndoState | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const rowRefs = useRef(new Map<string, HTMLLIElement>());
  const focusTarget = useRef(initialItem);
  const undoKey = useRef(0);
  const visible = rows.filter((item) => !removed.has(item.key));
  const current = visible.find((item) => item.key === selected)?.key ?? visible[0]?.key;
  const books = useBooks();
  const statementById = new Map(statements.map((row) => [row.id, row]));
  const lookups = options ? buildLookups(options) : null;
  const draftOf = (row: ClientStatementRow) => drafts[row.id] ?? initialDraft(row);

  useEffect(() => {
    const id = focusTarget.current;
    if (!id || dialog) return;
    const target = rowRefs.current.get(id);
    if (!target) return;
    focusTarget.current = "";
    target.focus();
  });

  useEffect(() => {
    function showShortcuts(event: globalThis.KeyboardEvent) {
      if (
        event.key !== "?" ||
        event.defaultPrevented ||
        event.isComposing ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        document.querySelector("dialog[open]")
      )
        return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable || target.closest("input, textarea, select"))
      )
        return;
      event.preventDefault();
      setShortcutsOpen(true);
    }

    window.addEventListener("keydown", showShortcuts);
    return () => window.removeEventListener("keydown", showShortcuts);
  }, []);

  function focus(key: string) {
    setSelected(key);
    focusTarget.current = key;
    const element = rowRefs.current.get(key);
    if (element && !document.querySelector("dialog[open]")) {
      focusTarget.current = "";
      element.focus();
    }
  }

  function nextKey(item: ActionItem, keys: ReadonlySet<string>, acrossPages = false) {
    const offset = visible.findIndex((candidate) => candidate.key === item.key);
    const available = (candidate: ActionItem) => !keys.has(candidate.key);
    return (
      visible.slice(offset + 1).find(available)?.key ||
      (acrossPages && nextPageItem) ||
      visible.slice(0, offset).reverse().find(available)?.key ||
      (acrossPages ? previousPageItem : "")
    );
  }

  // Returning from an existing detail flow selects its row if it still needs work, then its neighbor.
  function rememberReturn(item: ActionItem) {
    const url = new URL(window.location.href);
    url.searchParams.set("item", item.key);
    const next = nextKey(item, new Set([item.key]));
    if (next) url.searchParams.set("next", next);
    else url.searchParams.delete("next");
    window.history.replaceState(null, "", url);
  }

  function workLink(item: ActionItem, href: string) {
    return actionWorkHref(href, {
      ...query,
      item: item.key,
      next: nextKey(item, new Set([item.key]), true),
    });
  }

  function openWork(item: ActionItem, href: string) {
    rememberReturn(item);
    router.push(workLink(item, href));
  }

  function remove(item: ActionItem, ids: string[] = []) {
    const keys = new Set([
      item.key,
      ...rows
        .filter((candidate) => candidate.statementId && ids.includes(candidate.statementId))
        .map((candidate) => candidate.key),
    ]);
    setRemoved((previous) => new Set([...previous, ...keys]));
    const active = document.activeElement;
    const itemElement = rowRefs.current.get(item.key);
    const activeRowRemoved = [...keys].some((key) => rowRefs.current.get(key)?.contains(active));
    if (activeRowRemoved || (itemElement && selected === item.key && active === document.body)) {
      const next = nextKey(item, keys);
      if (next) focus(next);
      else document.getElementById("action-search")?.focus();
    }
    router.refresh();
  }

  async function perform<T>(
    item: ActionItem,
    operation: () => Promise<ActionResult<T>>,
    success: (data: T) => void,
  ) {
    if (writing.current) return;
    writing.current = true;
    setBusy(true);
    setErrors((old) => {
      const next = { ...old };
      delete next[item.key];
      return next;
    });
    try {
      const result = await operation().catch((): ActionError => ({
        ok: false,
        error: UNCERTAIN,
        fieldErrors: {},
      }));
      if (result.ok) success(result.data);
      else setErrors((old) => ({ ...old, [item.key]: result }));
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }

  function settle(
    item: ActionItem,
    operation: () => Promise<ActionResult<SettledStatement>>,
    message: string,
  ) {
    setDialog(null);
    focus(item.key);
    void perform(item, operation, (data) => {
      remove(item, data.transactionIds);
      const group = undoGroup(data);
      if (!group) return;
      setUndo({
        key: ++undoKey.current,
        message,
        ...(data.ruleSuggestionId ? { ruleSuggestionId: data.ruleSuggestionId } : {}),
        groups: [group],
      });
    });
  }

  function register(item: ActionItem, row: ClientStatementRow, draft: RowDraft) {
    settle(
      item,
      () => registerStatementAction(row.id, registerInput(row, draft)),
      "明細を登録しました",
    );
  }

  function ignore(item: ActionItem, row: ClientStatementRow, reason = "", ruleId = "") {
    settle(item, () => ignoreStatementAction(row.id, { reason, ruleId }), "明細を無視しました");
  }

  function transfer(
    item: ActionItem,
    row: ClientStatementRow,
    draft: RowDraft,
    counterpart: string,
    fee = "",
  ) {
    settle(
      item,
      () => transferStatementAction(row.id, transferInput(row, draft, counterpart, fee)),
      "振替を登録しました",
    );
  }

  function primary(item: ActionItem, row: ClientStatementRow | undefined) {
    if (item.calendarId) {
      const id = item.calendarId;
      void perform(
        item,
        () => completeCalendarItemAction(id),
        () => {
          remove(item);
          toast(`「${item.title}」を完了にしました`);
        },
      );
      return;
    }
    if (item.href) {
      openWork(item, item.href);
      return;
    }
    if (!row) return;
    if (item.evidence?.length) {
      setDialog({ kind: "evidence", row, item });
      return;
    }
    const draft = draftOf(row);
    const plan = primaryPlan(row, draft);
    switch (plan.kind) {
      case "split":
        setDialog({ kind: "split", row, item });
        break;
      case "register":
        register(item, row, draft);
        break;
      case "ignore":
        ignore(item, row, draft.ignoredReason, ruleIdOf(row, draft));
        break;
      case "transfer":
        transfer(item, row, draft, plan.counterpart);
        break;
      case "transferDialog":
        setDialog({ kind: "transfer", row, item });
        break;
      case "edit":
        setDialog({ kind: "edit", row, item });
        break;
    }
  }

  function onRowKey(
    event: KeyboardEvent<HTMLLIElement>,
    item: ActionItem,
    row: ClientStatementRow | undefined,
  ) {
    if (
      event.target !== event.currentTarget ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.shiftKey ||
      event.nativeEvent.isComposing
    )
      return;
    const key = event.key.toLowerCase();
    if (key === "arrowup" || key === "arrowdown") {
      event.preventDefault();
      const index = visible.indexOf(item) + (key === "arrowup" ? -1 : 1);
      const next = visible[index];
      if (next) focus(next.key);
    } else if (key === "enter") {
      event.preventDefault();
      primary(item, row);
    } else if (key === "e") {
      const href =
        item.documentId && item.kind !== "statement"
          ? `/books/evidence/${item.documentId}`
          : item.href;
      if (row || href) event.preventDefault();
      if (row) setDialog({ kind: "edit", row, item });
      else if (href) openWork(item, href);
    } else if (key === "w") {
      if (item.canRecordReceipt) {
        event.preventDefault();
        openWork(item, receiptPaymentHref(item, "company"));
      }
    } else if (key === "i" && row) {
      event.preventDefault();
      ignore(item, row);
    } else if (key === "z" && undo) {
      event.preventDefault();
      void undoStatement(undo);
    }
  }

  async function undoStatement(state: UndoState) {
    const [group] = state.groups;
    if (!group || writing.current) return;
    setUndo(null);
    writing.current = true;
    setBusy(true);
    try {
      const result = await reopenStatementAction(group.id, {
        reason: "登録直後の取消",
        expectedJournalEntryId: group.journalEntryId,
      }).catch(() => null);
      if (!result?.ok) {
        toast(result?.error ?? UNCERTAIN, { tone: "error" });
        return;
      }
      if (result.data.skippedCount) {
        toast(skippedUndoMessage(result.data.skippedCount));
        router.refresh();
        return;
      }
      const ids = new Set(result.data.reopenedIds.map((id) => `statement:${id}`));
      setRemoved((previous) => new Set([...previous].filter((key) => !ids.has(key))));
      focus(`statement:${group.id}`);
      toast("取り消しました");
      router.refresh();
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }

  function closeDialog() {
    setDialog(null);
    if (dialog) focus(dialog.item.key);
  }

  return (
    <>
      {visible.length ? (
        <div className="mb-1 flex justify-end">
          <Button
            variant="ghost"
            size="sm"
            aria-label="キーボード操作"
            className="[@media(pointer:coarse)]:hidden"
            aria-haspopup="dialog"
            title="キーボード操作"
            onClick={() => setShortcutsOpen(true)}
          >
            <span aria-hidden="true">?</span>
          </Button>
        </div>
      ) : null}
      {visible.length ? (
        <ul
          aria-label="要対応の一覧"
          className="divide-y divide-border rounded-card [&>li:first-child]:rounded-t-card [&>li:last-child]:rounded-b-card border border-border bg-surface"
        >
          {visible.map((item) => {
            const row = item.statementId ? statementById.get(item.statementId) : undefined;
            const draft = row ? draftOf(row) : null;
            const [kind, icon] = KIND_LABELS[item.kind];
            const documentType = item.salesDocumentType;
            const kindLabel = documentType
              ? documentType === "receipt"
                ? "領収書"
                : INVOICE_DOC_TYPE_LABELS[documentType]
              : kind;
            const date = item.dueDate ?? item.date;
            const due = item.dueDate ? daysBetween(today, item.dueDate) : null;
            const dueText =
              due === null
                ? null
                : due < 0
                  ? `${-due} 日超過`
                  : due === 0
                    ? "本日が期日"
                    : `あと ${due} 日`;
            const statusTone =
              due !== null && due < 0
                ? "danger"
                : (item.tone ?? (due !== null && due <= 7 ? "warn" : null));
            const issue = errors[item.key]?.error ?? row?.error;
            const amount = item.amount ?? null;
            const label =
              draft && !item.evidence?.length
                ? { register: "記録", transfer: "振替", ignore: "無視" }[draft.mode]
                : item.evidence?.length && !item.documentId
                  ? "候補を確認"
                  : item.label;
            const href = item.calendarId ? undefined : item.href;
            const workHref = href ? workLink(item, href) : undefined;
            return (
              <li
                key={item.key}
                ref={(element) => {
                  if (element) rowRefs.current.set(item.key, element);
                  else rowRefs.current.delete(item.key);
                }}
                tabIndex={current === item.key ? 0 : -1}
                onFocus={() => setSelected(item.key)}
                onKeyDown={(event) => onRowKey(event, item, row)}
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
                        {date ? shortDate(date, thisYear) : "—"}
                      </span>
                      <span className="ml-1 lg:ml-0">{kindLabel}</span>
                    </span>
                  </div>
                  <div className="min-w-0 break-words">
                    <p className="text-[14px] font-semibold">{item.title}</p>
                    <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[12px] text-muted">
                      {(draft?.mode === "transfer" && item.status === "証憑なし") ||
                      (draft?.mode === "transfer" && item.status === "入金") ? null : (
                        <span
                          className={`${TAG} ${statusTone ? TONES[statusTone] : "border-border bg-track text-muted"}`}
                        >
                          {item.status}
                        </span>
                      )}
                      {dueText ? <span>{dueText}</span> : null}
                      {item.partner && item.partner !== item.title ? (
                        <span
                          className={
                            item.estimated?.partner ? "border-b border-dotted border-current" : ""
                          }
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
                <div className="flex min-w-0 flex-wrap items-center gap-1">
                  {row && draft && lookups
                    ? [
                        {
                          name:
                            !draft.edited && row.suggestion?.splitTemplate
                              ? `分割: ${row.suggestion.splitTemplate.name}`
                              : lookups.accounts.get(draft.accountId)?.name,
                          source:
                            !draft.edited && row.suggestion?.splitTemplate
                              ? "rule"
                              : row.suggestion?.sources.account,
                          reason: accountReason(row, draft),
                        },
                        {
                          name: lookups.partners.get(draft.partnerId),
                          source: row.suggestion?.sources.partner,
                        },
                        {
                          name: options?.showSegments
                            ? lookups.segments.get(draft.segmentId)
                            : null,
                          source: row.suggestion?.sources.segment,
                        },
                        {
                          name:
                            draft.mode === "transfer"
                              ? (lookups.wallets.get(draft.transferToWalletId)?.name ?? "振替")
                              : null,
                          source: row.suggestion?.sources.transfer,
                        },
                      ].map(({ name, source, reason }, index) =>
                        name ? (
                          <button
                            key={index}
                            type="button"
                            aria-label={reason ? `${name} ${reason}` : undefined}
                            title={
                              reason ??
                              (source === "rule" && !draft.edited
                                ? "ルール"
                                : draft.edited
                                  ? "編集済み"
                                  : "推定")
                            }
                            onClick={() =>
                              setDialog({
                                kind: primaryPlan(row, draft).kind === "split" ? "split" : "edit",
                                item,
                                row,
                              })
                            }
                            className={`${TAG} border-border-2 text-muted hover:text-text ${source === "rule" || draft.edited ? "" : "border-dashed"}`}
                          >
                            {name}
                          </button>
                        ) : null,
                      )
                    : null}
                </div>
                <div className="flex min-w-0 flex-wrap items-center justify-end gap-1">
                  {item.convertToInvoiceHref ? (
                    <ButtonLink
                      href={workLink(item, item.convertToInvoiceHref)}
                      onNavigate={() => rememberReturn(item)}
                      size="sm"
                      variant="secondary"
                      className="max-w-full whitespace-normal"
                    >
                      請求書にする
                    </ButtonLink>
                  ) : null}
                  {books && item.canRecordReceipt ? (
                    PAYMENTS.map(({ method, label }) => (
                      <ButtonLink
                        key={method}
                        href={workLink(item, receiptPaymentHref(item, method))}
                        onNavigate={() => rememberReturn(item)}
                        size="sm"
                        variant={method === "company" ? "ghost" : "secondary"}
                        className="max-w-full whitespace-normal"
                      >
                        {label}
                      </ButtonLink>
                    ))
                  ) : workHref ? (
                    <ButtonLink
                      href={workHref}
                      onNavigate={() => rememberReturn(item)}
                      size="sm"
                      variant={item.kind === "waiting" ? "secondary" : "primary"}
                      className="max-w-full whitespace-normal"
                    >
                      {label}
                    </ButtonLink>
                  ) : !row && !item.calendarId ? (
                    <span className="text-sm text-muted">{label}</span>
                  ) : (
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={busy}
                      onClick={() => primary(item, row)}
                      className="max-w-full whitespace-normal"
                    >
                      {label}
                    </Button>
                  )}
                  {row && options ? (
                    <RowMenu
                      label={`${item.title}のその他`}
                      items={[
                        ...(BigInt(row.amount) > 0n
                          ? [
                              {
                                label: "入金を照合する",
                                href: workLink(
                                  item,
                                  `/invoices/apply?statement=${row.id}&from=actions`,
                                ),
                              },
                            ]
                          : []),
                        {
                          label: "振替にする",
                          onSelect: () => setDialog({ kind: "transfer", item, row }),
                        },
                        {
                          label: "理由をつけて無視",
                          onSelect: () => setDialog({ kind: "ignore", item, row }),
                        },
                        {
                          label: "証憑を紐づける",
                          onSelect: () => setDialog({ kind: "documents", item, row }),
                        },
                        { label: "メモ", onSelect: () => setDialog({ kind: "note", item, row }) },
                        { label: "分割", onSelect: () => setDialog({ kind: "split", item, row }) },
                        {
                          label: "ルールにする",
                          onSelect: () => setDialog({ kind: "rule", item, row }),
                        },
                      ]}
                    />
                  ) : null}
                </div>
                {issue ? (
                  <p role="alert" className="col-span-full text-[13px] text-danger">
                    {issue}
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : (
        empty
      )}
      <Sheet open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} title="キーボード操作">
        <dl className="divide-y divide-border text-sm">
          {SHORTCUTS.map(([key, action]) => (
            <div key={key} className="grid grid-cols-[5rem_1fr] items-baseline gap-3 py-2">
              <dt>
                <kbd className="num font-semibold">{key}</kbd>
              </dt>
              <dd>{action}</dd>
            </div>
          ))}
        </dl>
      </Sheet>
      {dialog?.kind === "evidence" ? (
        <EvidenceReview
          item={dialog.item}
          row={dialog.row}
          onClose={closeDialog}
          onBrowse={() => setDialog({ ...dialog, kind: "documents" })}
          onEdit={() => setDialog({ ...dialog, kind: "edit" })}
        />
      ) : null}
      {dialog?.kind === "documents" ? (
        <StatementDocumentsSheet row={dialog.row} thisYear={thisYear} onClose={closeDialog} />
      ) : null}
      {dialog?.kind === "edit" && options && lookups ? (
        <EditDialog
          row={dialog.row}
          draft={draftOf(dialog.row)}
          focus="account"
          errors={errors[dialog.item.key]?.fieldErrors ?? null}
          options={options}
          lookups={lookups}
          thisYear={thisYear}
          onCancel={closeDialog}
          onApply={(draft) => {
            setDrafts({ ...drafts, [dialog.row.id]: draft });
            closeDialog();
          }}
          onRegister={(draft) => register(dialog.item, dialog.row, draft)}
          onTransfer={() => setDialog({ ...dialog, kind: "transfer" })}
          onIgnore={() => setDialog({ ...dialog, kind: "ignore" })}
        />
      ) : null}
      {dialog?.kind === "transfer" && options && lookups ? (
        <TransferDialog
          row={dialog.row}
          draft={draftOf(dialog.row)}
          options={options}
          lookups={lookups}
          thisYear={thisYear}
          onCancel={closeDialog}
          onTransfer={({ counterpart, fee }) =>
            transfer(dialog.item, dialog.row, draftOf(dialog.row), counterpart, fee)
          }
        />
      ) : null}
      {dialog?.kind === "ignore" ? (
        <IgnoreDialog
          row={dialog.row}
          initialReason={draftOf(dialog.row).ignoredReason}
          thisYear={thisYear}
          onCancel={closeDialog}
          onIgnore={(reason) => ignore(dialog.item, dialog.row, reason)}
        />
      ) : null}
      {dialog?.kind === "note" ? (
        <NoteDialog
          row={dialog.row}
          thisYear={thisYear}
          onCancel={closeDialog}
          onSaved={() => {
            closeDialog();
            router.refresh();
          }}
        />
      ) : null}
      {dialog?.kind === "split" && options && lookups ? (
        <SplitDialog
          row={dialog.row}
          draft={draftOf(dialog.row)}
          options={options}
          lookups={lookups}
          thisYear={thisYear}
          onCancel={closeDialog}
          onSubmit={async (input) => {
            const result = await registerStatementAction(dialog.row.id, input);
            if (result.ok) {
              const ids = result.data.transactionIds;
              closeDialog();
              remove(dialog.item, ids);
              const group = undoGroup(result.data);
              if (group)
                setUndo({
                  key: ++undoKey.current,
                  message: "明細を分割して記録しました",
                  groups: [group],
                });
              router.refresh();
            }
            return result;
          }}
        />
      ) : null}
      {dialog?.kind === "rule" && options ? (
        <RuleSheet
          rule={null}
          initial={{
            ...emptyRuleValues(),
            walletId: dialog.row.walletId,
            descriptionContains: dialog.row.descriptionRaw.slice(0, 100),
            sign: BigInt(dialog.row.amount) < 0n ? "out" : "in",
            mode:
              primaryPlan(dialog.row, draftOf(dialog.row)).kind === "split"
                ? "suggest"
                : draftOf(dialog.row).mode,
            splitTemplateId: !draftOf(dialog.row).edited
              ? (dialog.row.suggestion?.splitTemplate?.id ?? "")
              : "",
            accountId: draftOf(dialog.row).accountId,
            taxCategoryCode: draftOf(dialog.row).taxCategoryCode,
            transferToWalletId: draftOf(dialog.row).transferToWalletId,
          }}
          options={options}
          showSegments={options?.showSegments ?? false}
          onClose={closeDialog}
          onSaved={() => router.refresh()}
        />
      ) : null}
      <UndoBar
        undo={undo}
        onUndo={(state) => void undoStatement(state)}
        onExpire={() => setUndo(null)}
      />
    </>
  );
}
