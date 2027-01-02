"use client";

import type { DocumentDeal } from "@niho-finance/db";
import { useBooks } from "@/components/app-shell/books-context";
import type { ActionItem } from "@niho-finance/db";
import { type CalendarDate } from "@niho-finance/ledger";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ActionRow, TAG } from "./action-row";
import { Button, ButtonLink } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { actionWorkHref, type ActionQuery } from "@/lib/action-center-view";
import type { ActionError, ActionResult } from "@/lib/action-types";
import type { ActionDetailsProps } from "./page";
import {
  ignoreStatementAction,
  offsetCardStatementsAction,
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
  settlesImmediately,
  type ChipField,
  registerInput,
  ruleIdOf,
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

const UNCERTAIN = "処理結果を確認できません。画面を読み直して状態を確認してください";
const SHORTCUTS = [
  ["↑ / ↓", "行を移動"],
  ["Enter", "主な操作"],
  ["E", "開いて編集"],
  ["W", "明細と照合"],
  ["I", "無視"],
  ["Z", "直前の操作を取り消す"],
] as const;

type StatementDialog = {
  focus?: ChipField;
  kind: "edit" | "transfer" | "evidence" | "documents" | "ignore" | "note" | "split" | "rule";
  row: ClientStatementRow;
  item: ActionItem;
};

const PAYMENTS = [
  { method: "cash", label: "現金" },
  { method: "owner", label: "役員立替" },
  { method: "company", label: "明細と照合" },
] as const;

function receiptPaymentHref(item: ActionItem, method: (typeof PAYMENTS)[number]["method"]) {
  return `/record?type=expense&document=${item.documentId}&payment=${method}`;
}

function stripeHref(stripe: NonNullable<ActionItem["stripe"]>) {
  const path = stripe.kind === "payment" ? "payments" : "disputes";
  return `https://dashboard.stripe.com/${encodeURIComponent(stripe.account)}/${path}/${encodeURIComponent(stripe.id)}`;
}

export function ActionList({
  deal,
  rows,
  statements,
  completeCalendarItem,
  reopenCalendarItem,
  options,
  today,
  thisYear,
  initialItem,
  query,
  nextPageItem,
  previousPageItem,
  empty,
}: {
  deal?: DocumentDeal | null;
  rows: readonly ActionItem[];
  completeCalendarItem: ActionDetailsProps["completeCalendarItem"];
  reopenCalendarItem: ActionDetailsProps["reopenCalendarItem"];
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

    const open = () => setShortcutsOpen(true);
    window.addEventListener("keydown", showShortcuts);
    window.addEventListener("action-shortcuts", open);
    return () => {
      window.removeEventListener("keydown", showShortcuts);
      window.removeEventListener("action-shortcuts", open);
    };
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
    setDrafts((previous) => ({ ...previous, [row.id]: draft }));
    settle(
      item,
      () =>
        registerStatementAction(
          row.id,
          registerInput(row, draft),
          undefined,
          draft.dealId || undefined,
        ),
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
    if (item.offsetId) {
      const id = item.offsetId;
      void perform(
        item,
        () => offsetCardStatementsAction(id),
        (data) => remove(item, data.transactionIds),
      );
      return;
    }
    if (item.stripe && !item.href) {
      window.open(stripeHref(item.stripe), "_blank", "noopener,noreferrer");
      return;
    }
    if (item.calendarId && completeCalendarItem) {
      const id = item.calendarId;
      void perform(
        item,
        () => completeCalendarItem(id),
        () => {
          remove(item);
          setUndo({
            key: ++undoKey.current,
            message: `「${item.title}」を完了にしました`,
            groups: [],
            calendarId: id,
          });
        },
      );
      return;
    }
    if (item.href) {
      openWork(item, item.href);
      return;
    }
    if (!row) return;
    if (item.cardReview) {
      setDialog({ kind: (row.cardRefund?.lines.length ?? 0) > 1 ? "split" : "edit", row, item });
      return;
    }
    if (errors[item.key] && drafts[row.id]) {
      setDialog({ kind: "edit", row, item });
      return;
    }
    if (item.evidence?.length) {
      setDialog({ kind: "evidence", row, item });
      return;
    }
    if (!lookups) return;
    const draft = draftOf(row);
    const plan = primaryPlan(row, draft, lookups);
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
        setDialog({ kind: "edit", row, item, focus: plan.focus });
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
    } else if (key === "i" && row && !item.href) {
      event.preventDefault();
      ignore(item, row);
    }
  }

  async function undoStatement(state: UndoState) {
    const [group] = state.groups;
    if (writing.current) return;
    if (state.calendarId && reopenCalendarItem) {
      const id = state.calendarId;
      setUndo(null);
      writing.current = true;
      setBusy(true);
      try {
        const result = await reopenCalendarItem(id).catch(() => null);
        if (!result?.ok) toast(result?.error ?? UNCERTAIN, { tone: "error" });
        else {
          setRemoved(
            (previous) => new Set([...previous].filter((key) => key !== `deadline:${id}`)),
          );
          focus(`deadline:${id}`);
          router.refresh();
        }
      } finally {
        writing.current = false;
        setBusy(false);
      }
      return;
    }
    if (!group) return;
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
        <ul
          aria-label="要対応の一覧"
          className="divide-y divide-border rounded-card [&>li:first-child]:rounded-t-card [&>li:last-child]:rounded-b-card border border-border bg-surface"
        >
          {visible.map((item) => {
            const row = item.statementId ? statementById.get(item.statementId) : undefined;
            const draft = row ? draftOf(row) : null;
            const issue = errors[item.key]?.error ?? row?.error;

            const immediate =
              row &&
              draft &&
              lookups &&
              !item.href &&
              !item.evidence?.length &&
              !errors[item.key] &&
              settlesImmediately(primaryPlan(row, draft, lookups));
            const label =
              draft && !item.cardReview && !item.href && !item.evidence?.length
                ? { register: "記録", transfer: "振替", ignore: "無視" }[draft.mode]
                : item.evidence?.length && !item.documentId
                  ? "候補を確認"
                  : item.label;
            const href = item.href;
            const workHref = href ? workLink(item, href) : undefined;
            return (
              <ActionRow
                key={item.key}
                item={item}
                today={today}
                thisYear={thisYear}
                mode={draft?.mode}
                workHref={workHref}
                rememberReturn={rememberReturn}
                issue={issue}
                current={current}
                rowRefs={rowRefs}
                setSelected={setSelected}
                onKeyDown={(event) => onRowKey(event, item, row)}
              >
                <div className="flex min-w-0 flex-wrap items-center gap-1">
                  {row && draft && lookups && !item.href
                    ? [
                        {
                          name:
                            !draft.edited && (row.cardRefund?.lines.length ?? 0) > 1
                              ? "分割: 売上の取消"
                              : !draft.edited && row.suggestion?.splitTemplate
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
                                kind:
                                  primaryPlan(row, draft, lookups).kind === "split"
                                    ? "split"
                                    : "edit",
                                item,
                                row,
                              })
                            }
                            className={`hit-target ${TAG} border-border-2 text-muted hover:text-text ${item.cardReview ? "min-h-11" : ""} ${source === "rule" || draft.edited ? "" : "border-dashed"}`}
                          >
                            {name}
                          </button>
                        ) : null,
                      )
                    : null}
                </div>
                <div className="flex min-w-0 flex-wrap items-center justify-end gap-1">
                  {item.stripe && (
                    <a
                      href={stripeHref(item.stripe)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex min-h-11 items-center justify-center rounded-lg border border-border-2 px-3 text-[13px] font-bold"
                    >
                      {item.stripe.kind === "payment" ? "Stripe で返金する" : item.label}
                      <span className="sr-only">（新しいタブで開きます）</span>
                    </a>
                  )}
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
                        variant="secondary"
                        className="max-w-full whitespace-normal"
                      >
                        {label}
                      </ButtonLink>
                    ))
                  ) : workHref && !item.calendarId ? (
                    <ButtonLink
                      href={workHref}
                      onNavigate={() => rememberReturn(item)}
                      size="sm"
                      variant="secondary"
                      className={
                        item.stripe
                          ? "min-h-11 max-w-full whitespace-normal"
                          : "max-w-full whitespace-normal"
                      }
                    >
                      {label}
                    </ButtonLink>
                  ) : item.stripe ? null : !row && !item.calendarId && !item.offsetId ? (
                    <span className="text-sm text-muted">{label}</span>
                  ) : (
                    <Button
                      size="sm"
                      variant={immediate ? "primary" : "secondary"}
                      disabled={busy}
                      onClick={() => primary(item, row)}
                      className={
                        item.offsetId || item.cardReview
                          ? "min-h-11 max-w-full whitespace-normal"
                          : "max-w-full whitespace-normal"
                      }
                    >
                      {label}
                    </Button>
                  )}
                  {row && options ? (
                    <RowMenu
                      label={`${item.title}のその他`}
                      items={[
                        ...(item.kind === "deposit"
                          ? [
                              {
                                label: "ほかの入金として記録",
                                onSelect: () => setDialog({ kind: "edit", item, row }),
                              },
                            ]
                          : BigInt(row.amount) > 0n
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
                        ...(item.kind === "deposit"
                          ? []
                          : [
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
                              {
                                label: "メモ",
                                onSelect: () => setDialog({ kind: "note", item, row }),
                              },
                              {
                                label: "分割",
                                onSelect: () => setDialog({ kind: "split", item, row }),
                              },
                              {
                                label: "ルールにする",
                                onSelect: () => setDialog({ kind: "rule", item, row }),
                              },
                            ]),
                      ]}
                    />
                  ) : null}
                </div>
              </ActionRow>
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
          deal={deal}
          row={dialog.row}
          draft={draftOf(dialog.row)}
          focus={dialog.focus ?? "account"}
          issue={errors[dialog.item.key]?.error}
          errors={errors[dialog.item.key]?.fieldErrors ?? null}
          options={options}
          lookups={lookups}
          thisYear={thisYear}
          onCancel={closeDialog}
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
          deal={deal}
          row={dialog.row}
          draft={draftOf(dialog.row)}
          options={options}
          lookups={lookups}
          thisYear={thisYear}
          onCancel={closeDialog}
          onSubmit={async (input, dealId) => {
            const result = await registerStatementAction(dialog.row.id, input, undefined, dealId);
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
              primaryPlan(dialog.row, draftOf(dialog.row), buildLookups(options)).kind === "split"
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
