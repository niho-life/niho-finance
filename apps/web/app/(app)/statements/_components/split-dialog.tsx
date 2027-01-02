"use client";
import { DealField } from "@/components/entry-deal";
import type { DocumentDeal } from "@niho-finance/db";
import { ExpenseScheduleFields } from "../../entries/_components/expense-schedule-fields";

import {
  ACCOUNT_KIND_LABELS,
  splitTemplateLines,
  taxCategoryCodeOn,
  type Side,
} from "@niho-finance/ledger";
import { useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { FormField, Input, Select } from "@/components/ui/form";
import { MoneyInput } from "@/components/ui/money-input";
import { formLevelErrors, type ActionError, type ActionResult } from "@/lib/action-types";
import { formatYenDisplay } from "@/lib/format";
import { accountLabel, fiscalYearOn, TaxCategoryOptions } from "../../entries/_components/form-kit";
import type { SettledStatement } from "../actions";
import { DialogAlert, Modal } from "./modal";
import {
  accountChoices,
  amountOf,
  directionOf,
  fillSplitRemainder,
  splitTotals,
  taxFits,
  ruleIdOf,
  shortDate,
  signedAmount,
  withAccount,
  type ClientStatementRow,
  type Lookups,
  type RowDraft,
  type StatementOptions,
} from "./model";

interface SplitLine {
  key: number;
  schedule?: RowDraft["schedule"];
  side?: Side;
  automatic?: boolean;
  unavailable?: string[];
  subAccountId: string;
  partnerId: string;
  accountId: string;
  taxCategoryCode: string;
  amount: string;
  segmentId: string;
  description: string;
  touched: RowDraft["touched"];
}

const LINE_FIELDS = [
  "subAccountId",
  "partnerId",
  "accountId",
  "taxCategoryCode",
  "amount",
  "segmentId",
  "description",
] as const;

function emptyLine(key: number, segmentId: string): SplitLine {
  return {
    key,
    subAccountId: "",
    partnerId: "",
    accountId: "",
    taxCategoryCode: "",
    amount: "",
    segmentId,
    description: "",
    touched: { taxCategoryCode: false, segmentId: false },
  };
}

/**
 * 分割 (15 §9): one entry with several lines of 科目 · 税区分 · 金額（税込）· セグメント · 摘要. 登録 is
 * enabled when the lines add up to the amount of the statement line (差額 0, bold, never red); the
 * server checks the total again (`lines`) and names the cell of each problem (`lines.<i>.<field>`).
 */
export function SplitDialog({
  deal,
  row,
  draft,
  options,
  lookups,
  thisYear,
  onCancel,
  onSubmit,
}: {
  deal?: DocumentDeal | null;
  row: ClientStatementRow;
  draft: RowDraft;
  options: StatementOptions;
  lookups: Lookups;
  thisYear: number;
  onCancel: () => void;
  /** Registers the split; the dialog shows the problems of a failure. */
  onSubmit: (input: unknown, dealId?: string) => Promise<ActionResult<SettledStatement>>;
}) {
  const [dealId, setDealId] = useState(draft.dealId ?? "");
  const id = useId();
  const direction = directionOf(row);
  const wallet = lookups.wallets.get(row.walletId);
  const amount = amountOf(row);
  const templates = (options.entryTemplates ?? []).flatMap((item) => {
    const lines = splitTemplateLines(
      item.body.lines,
      wallet?.accountId ?? "",
      amount,
      lookups.accounts,
    );
    return lines ? [{ ...item, lines }] : [];
  });
  const initial = !draft.edited
    ? templates.find((item) => item.id === row.suggestion?.splitTemplate?.id)
    : undefined;
  const [templateId, setTemplateId] = useState(initial?.id ?? "");
  function templateLines(item: (typeof templates)[number]): SplitLine[] {
    return fillSplitRemainder(
      item.lines.map((line, key) => ({
        ...line,
        key,
        taxCategoryCode: taxCategoryCodeOn(line.taxCategoryCode, {
          date: row.txnDate,
          origin: item.body.entryDate,
          accountCode: lookups.accounts.get(line.accountId)?.code,
        }),
        amount: "",
        description: line.description ?? "",
        segmentId: line.segmentId ?? "",
        partnerId: line.partnerId ?? "",
        subAccountId: line.subAccountId ?? "",
        touched: { taxCategoryCode: true, segmentId: true },
      })),
      amount,
    );
  }
  function defaultLines() {
    if (!draft.edited && row.cardRefund && row.cardRefund.lines.length > 1)
      return row.cardRefund.lines.map((line, key) => ({
        ...emptyLine(key, line.segmentId),
        ...line,
        touched: { taxCategoryCode: true, segmentId: true },
      }));
    return [
      {
        ...emptyLine(0, draft.segmentId),
        accountId: draft.accountId,
        schedule: draft.schedule,
        taxCategoryCode: draft.taxCategoryCode,
        touched: draft.touched,
      },
      emptyLine(1, walletSegmentId ?? ""),
    ];
  }
  const walletSegmentId = wallet?.defaultSegmentId ?? null;
  const [partnerId, setPartnerId] = useState(initial ? "" : draft.partnerId);
  const [description, setDescription] = useState(initial?.body.description ?? draft.description);
  const [nextKey, setNextKey] = useState(
    initial?.lines.length ?? Math.max(2, row.cardRefund?.lines.length ?? 0),
  );
  const [lines, setLines] = useState<SplitLine[]>(() =>
    initial ? templateLines(initial) : defaultLines(),
  );
  function chooseTemplate(id: string) {
    const item = templates.find((template) => template.id === id);
    const next = item ? templateLines(item) : defaultLines();
    setTemplateId(id);
    setLines(next);
    setNextKey(next.length);
    setPartnerId(item ? "" : draft.partnerId);
    setDescription(item?.body.description ?? draft.description);
    setError(null);
  }
  const [error, setError] = useState<ActionError | null>(null);
  const [pending, startTransition] = useTransition();

  const size = amount < 0n ? -amount : amount;
  const year = fiscalYearOn(row.txnDate, options.fiscalYears);
  const { total, difference, complete } = splitTotals(lines, amount);
  const linePartners = templates
    .find((item) => item.id === templateId)
    ?.lines.some((line) => line.partnerId || line.unavailable?.includes("partnerId"));
  const deductionSide = amount < 0n ? "credit" : "debit";
  function lineDirection(line: SplitLine) {
    if (line.side !== deductionSide) return direction;
    return amount < 0n ? "in" : "out";
  }
  function addLine(deduction: boolean) {
    const line = emptyLine(nextKey, walletSegmentId ?? "");
    setLines([...lines, deduction ? { ...line, side: deductionSide } : line]);
    setNextKey(nextKey + 1);
  }

  function change(index: number, patch: Partial<SplitLine>) {
    const next = lines.map((line, at) =>
      at === index
        ? { ...line, ...patch, unavailable: line.unavailable?.filter((field) => !(field in patch)) }
        : line,
    );
    if (patch.amount === undefined) setLines(next);
    else if (lines[index]?.automatic)
      setLines(next.map((line, at) => (at === index ? { ...line, automatic: false } : line)));
    else setLines(fillSplitRemainder(next, amount));
    setError(null);
  }

  function changeAccount(index: number, accountId: string) {
    const line = lines[index];
    if (!line) return;
    const next = withAccount(
      {
        mode: "register",
        accountId: line.accountId,
        taxCategoryCode: line.taxCategoryCode,
        partnerId: "",
        segmentId: line.segmentId,
        description: "",
        transferToWalletId: "",
        counterpart: "",
        ignoredReason: "",
        edited: true,
        touched: line.touched,
      },
      accountId,
      {
        date: row.txnDate,
        direction: lineDirection(line),
        accounts: lookups.accounts,
        walletSegmentId,
      },
    );
    change(index, {
      accountId,
      subAccountId: "",
      taxCategoryCode: next.taxCategoryCode,
      schedule: undefined,
      segmentId: next.segmentId,
    });
  }

  const cellError = (index: number, field: (typeof LINE_FIELDS)[number]) =>
    error?.fieldErrors[`lines.${index}.${field}`] ??
    (lines[index]?.unavailable?.includes(field) ? "選び直してください" : undefined);
  const shown = (field: string) =>
    field === "partnerId" ||
    field === "description" ||
    lines.some((_, index) => LINE_FIELDS.some((name) => field === `lines.${index}.${name}`));
  const alerts = formLevelErrors(error, shown);

  return (
    <Modal
      wide
      title={row.cardRefund ? "売上の取消" : "分割して登録"}
      description={`${shortDate(row.txnDate, thisYear)} ${row.walletName} · ${row.descriptionRaw} ${signedAmount(row.amount)}`}
      busy={pending}
      onClose={onCancel}
      onSubmit={() => {
        if (difference !== 0n || !complete) return;
        startTransition(async () => {
          const result = await onSubmit(
            {
              description,
              partnerId,
              ruleId: templateId && templateId === initial?.id ? ruleIdOf(row, draft) : "",
              lines: lines.map((line) => ({
                accountId: line.accountId,
                schedule: line.schedule,
                side: line.side,
                subAccountId: line.subAccountId,
                amount: line.amount,
                taxCategoryCode: line.taxCategoryCode,
                segmentId: line.segmentId,
                partnerId: line.partnerId,
                description: line.description,
              })),
            },
            dealId || undefined,
          );
          if (!result.ok) setError(result);
        });
      }}
      footer={
        <>
          <Button variant="ghost" onClick={onCancel} disabled={pending}>
            キャンセル
          </Button>
          <Button
            type="submit"
            variant="primary"
            className={row.cardRefund ? "min-h-11" : ""}
            disabled={pending || difference !== 0n || !complete}
          >
            {pending ? "登録中…" : "登録"}
          </Button>
        </>
      }
    >
      {templates.length > 0 && (
        <FormField label="テンプレートから" htmlFor={`${id}-template`}>
          <Select
            id={`${id}-template`}
            value={templateId}
            onChange={(event) => chooseTemplate(event.currentTarget.value)}
          >
            <option value="">手入力</option>
            {templates.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </Select>
        </FormField>
      )}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <FormField label="取引先" htmlFor={`${id}-partner`} error={error?.fieldErrors.partnerId}>
          <Select
            id={`${id}-partner`}
            value={partnerId}
            onChange={(event) => setPartnerId(event.currentTarget.value)}
          >
            <option value="">なし</option>
            {options.partners.map((partner) => (
              <option key={partner.id} value={partner.id}>
                {partner.name}
              </option>
            ))}
          </Select>
        </FormField>
        <DealField deal={deal} partnerId={partnerId} value={dealId} onChange={setDealId} />
        <FormField
          label="摘要"
          htmlFor={`${id}-description`}
          error={error?.fieldErrors.description}
        >
          <Input
            id={`${id}-description`}
            value={description}
            maxLength={200}
            onChange={(event) => setDescription(event.currentTarget.value)}
          />
        </FormField>
      </div>

      <div role="table" aria-label="分割の行" className="flex flex-col gap-2">
        <div
          role="row"
          className={`hidden gap-2 text-[11px] font-bold text-muted md:grid ${options.showSegments ? "md:grid-cols-[minmax(0,1.4fr)_minmax(0,1.2fr)_112px_minmax(0,1fr)_minmax(0,1fr)_32px]" : "md:grid-cols-[minmax(0,1.4fr)_minmax(0,1.2fr)_112px_minmax(0,1fr)_32px]"}`}
        >
          <span role="columnheader">科目</span>
          <span role="columnheader">税区分</span>
          <span role="columnheader" className="text-right">
            金額（税込・円）
          </span>
          {options.showSegments ? <span role="columnheader">セグメント</span> : null}
          <span role="columnheader">摘要</span>
          <span role="columnheader">
            <span className="sr-only">削除</span>
          </span>
        </div>
        {lines.map((line, index) => {
          const groups = accountChoices(lineDirection(line), options);
          const subs = options.subAccounts.filter(
            (item) => item.accountId === line.accountId && item.isActive,
          );
          const label = (name: string) => `${index + 1} 行目の${name}`;
          const invalid = (field: (typeof LINE_FIELDS)[number]) =>
            cellError(index, field) ? true : undefined;
          return (
            <div
              key={line.key}
              role="row"
              className={`grid grid-cols-2 gap-2 border-b border-border pb-2 md:border-0 md:pb-0 ${options.showSegments ? "md:grid-cols-[minmax(0,1.4fr)_minmax(0,1.2fr)_112px_minmax(0,1fr)_minmax(0,1fr)_32px]" : "md:grid-cols-[minmax(0,1.4fr)_minmax(0,1.2fr)_112px_minmax(0,1fr)_32px]"}`}
            >
              {line.side === deductionSide && (
                <span role="cell" className="col-span-full -mb-1 text-xs text-muted">
                  控除
                </span>
              )}
              <span role="cell" className="col-span-2 min-w-0 md:col-span-1">
                <select
                  aria-label={label("科目")}
                  aria-invalid={invalid("accountId")}
                  value={line.accountId}
                  onChange={(event) => changeAccount(index, event.currentTarget.value)}
                  className="control min-h-9! py-1! text-[14px]!"
                >
                  <option value="">科目を選ぶ</option>
                  {groups.map((group) => (
                    <optgroup key={group.kind} label={ACCOUNT_KIND_LABELS[group.kind]}>
                      {group.accounts.map((account) => (
                        <option key={account.id} value={account.id}>
                          {accountLabel(account, group.accounts)}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
                <CellError message={cellError(index, "accountId")} />
                {(subs.length > 0 || line.unavailable?.includes("subAccountId")) && (
                  <Select
                    aria-label={label("補助科目")}
                    value={line.subAccountId}
                    onChange={(event) => change(index, { subAccountId: event.currentTarget.value })}
                  >
                    <option value="">補助科目なし</option>
                    {subs.map((sub) => (
                      <option key={sub.id} value={sub.id}>
                        {sub.name}
                      </option>
                    ))}
                  </Select>
                )}
                <CellError message={cellError(index, "subAccountId")} />
                {linePartners && (
                  <Select
                    aria-label={label("取引先")}
                    value={line.partnerId}
                    onChange={(event) => change(index, { partnerId: event.currentTarget.value })}
                  >
                    <option value="">取引先なし</option>
                    {options.partners
                      .filter((item) => item.isActive)
                      .map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.name}
                        </option>
                      ))}
                  </Select>
                )}
                <CellError message={cellError(index, "partnerId")} />
              </span>
              <span role="cell" className="min-w-0">
                <select
                  aria-label={label("税区分")}
                  aria-invalid={invalid("taxCategoryCode")}
                  value={line.taxCategoryCode}
                  onChange={(event) =>
                    change(index, {
                      taxCategoryCode: event.currentTarget.value,
                      touched: { ...line.touched, taxCategoryCode: true },
                    })
                  }
                  className="control min-h-9! py-1! text-[14px]!"
                >
                  <option value="">税区分</option>
                  <TaxCategoryOptions
                    categories={options.taxCategories.filter(
                      ({ code }) =>
                        code === line.taxCategoryCode || taxFits(code, lineDirection(line)),
                    )}
                    first={lineDirection(line) === "in" ? "sales" : "purchase"}
                    bookOnly={{
                      date: row.txnDate,
                      year,
                      gross: size,
                      selected: line.taxCategoryCode,
                    }}
                  />
                </select>
                <CellError message={cellError(index, "taxCategoryCode")} />
              </span>
              <span role="cell" className="min-w-0">
                <MoneyInput
                  aria-label={label("金額（税込・円）")}
                  aria-invalid={invalid("amount")}
                  value={line.amount}
                  onValueChange={(text) => change(index, { amount: text })}
                  placeholder="0"
                  className="min-h-9! py-1! text-[14px]!"
                />
                <CellError message={cellError(index, "amount")} />
              </span>
              {options.showSegments || line.unavailable?.includes("segmentId") ? (
                <span role="cell" className="min-w-0">
                  <select
                    aria-label={label("セグメント")}
                    aria-invalid={invalid("segmentId")}
                    value={line.segmentId}
                    onChange={(event) =>
                      change(index, {
                        segmentId: event.currentTarget.value,
                        touched: { ...line.touched, segmentId: true },
                      })
                    }
                    className="control min-h-9! py-1! text-[14px]!"
                  >
                    <option value="">セグメントなし</option>
                    {options.segments
                      .filter((segment) => segment.isActive)
                      .map((segment) => (
                        <option key={segment.id} value={segment.id}>
                          {segment.name}
                        </option>
                      ))}
                  </select>
                  <CellError message={cellError(index, "segmentId")} />
                </span>
              ) : null}
              <span role="cell" className="min-w-0">
                <input
                  aria-label={label("摘要")}
                  aria-invalid={invalid("description")}
                  value={line.description}
                  maxLength={200}
                  placeholder="任意"
                  onChange={(event) => change(index, { description: event.currentTarget.value })}
                  className="control min-h-9! py-1! text-[14px]!"
                />
                <CellError message={cellError(index, "description")} />
              </span>
              <span role="cell" className="flex items-start justify-end">
                <button
                  type="button"
                  aria-label={`${index + 1} 行目を削除`}
                  disabled={lines.length <= (templateId ? 1 : 2)}
                  onClick={() =>
                    setLines(
                      fillSplitRemainder(
                        lines.filter((_, at) => at !== index),
                        amount,
                      ),
                    )
                  }
                  className="inline-flex size-9 items-center justify-center rounded-lg text-muted hover:bg-black/5 hover:text-text disabled:opacity-40"
                >
                  ×
                </button>
              </span>
              {direction === "out" &&
                line.side !== "credit" &&
                lookups.accounts.get(line.accountId)?.kind === "expense" && (
                  <div className="col-span-full min-w-0">
                    <ExpenseScheduleFields
                      date={row.txnDate}
                      tax={line.taxCategoryCode}
                      value={line.schedule}
                      onChange={(schedule) => change(index, { schedule })}
                    />
                  </div>
                )}
            </div>
          );
        })}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="ghost"
          disabled={lines.length >= 30}
          onClick={() => addLine(false)}
        >
          ＋ 行を追加
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={lines.length >= 30}
          onClick={() => addLine(true)}
        >
          ＋ 控除を追加
        </Button>
      </div>
      <dl className="num ml-auto grid w-full max-w-72 grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-[14px]">
        <dt className="text-muted">合計</dt>
        <dd className="text-right">{formatYenDisplay(total)}</dd>
        <dt className="text-muted">明細の金額</dt>
        <dd className="text-right">{formatYenDisplay(size)}</dd>
        <dt className="font-bold">差額</dt>
        <dd className="text-right font-bold" aria-live="polite">
          {signedAmount(difference)}
        </dd>
      </dl>
      <DialogAlert messages={alerts} />
    </Modal>
  );
}

function CellError({ message }: { message: string | undefined }) {
  if (!message) return null;
  return <span className="mt-0.5 block text-[12px] font-bold text-danger">{message}</span>;
}
