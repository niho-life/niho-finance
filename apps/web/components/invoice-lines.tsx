"use client";

import { invoiceItemValues, itemPriceLabel, type AppliedItem } from "./invoice-item-values";
import type { InvoiceFormOptions, InvoiceItemValues } from "@niho-finance/db";
import {
  invoiceRateLabel,
  lineAmount,
  offersTaxCategory,
  type InvoiceLineAmountInput,
  type InvoiceTotals,
  type InvoiceRounding,
  type OrderQuantity,
  type SalesTaxCategoryCode,
} from "@niho-finance/ledger";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { MoneyInput } from "@/components/ui/money-input";
import { formatYenDisplay } from "@/lib/format";

/**
 * The parts the form of a document (18 §8) and the form of a 定期請求 (18 §14.5) share: the lines
 * (a template's have no date), the totals per rate and the 会計 fields of an invoice.
 */

/** A line as the forms hold it; `date` only on a document's lines. */
export interface EditorLine {
  key: string;
  orderLineId?: string;
  kind?: "amount" | "text";
  date?: string;
  name: string;
  quantity: string;
  unit: string;
  unitPrice: string;
  taxCategoryCode: string;
}

/** The most lines a document takes (the schema's limit). */
export const MAX_LINES = 100;

export function blankEditorLine(key: string, taxCategoryCode = "sales_10"): EditorLine {
  return {
    key,
    kind: "amount",
    date: "",
    name: "",
    quantity: "1",
    unit: "",
    unitPrice: "",
    taxCategoryCode,
  };
}

const DATED_GRID = "lg:grid-cols-[132px_minmax(0,1fr)_76px_68px_120px_156px_104px_40px]";
const UNDATED_GRID = "lg:grid-cols-[minmax(0,1fr)_76px_68px_120px_156px_104px_40px]";
const COMPACT_DATED_GRID = "lg:grid-cols-[96px_minmax(0,1fr)_56px_64px_96px_100px_80px_40px]";
const COMPACT_UNDATED_GRID = "lg:grid-cols-[minmax(0,1fr)_56px_64px_96px_100px_80px_40px]";

/**
 * 行の表 (18 §8): 日付 ・ 品名 ・ 数量 ・ 単位 ・ 単価 ・ 税区分 ・ 金額（自動）・ ×, folded into two
 * rows below 1024px. 「行を追加」 and 「値引きを追加」 (品名「値引き」, a negative price) focus the new
 * line. Errors come as `lines.<n>.<field>`.
 */
export function InvoiceLinesEditor({
  idPrefix,
  lines,
  onLinesChange,
  parsed,
  taxCategories,
  taxDate,
  rounding,
  pricesIncludeTax,
  withDate,
  compact = false,
  allowTextLines = false,
  itemSuggestions = [],
  items = [],
  taxRules,
  supplier,
  controls,
  orderQuantities,
  order,
  fieldError,
  ruleProblems,
}: {
  idPrefix: string;
  lines: readonly EditorLine[];
  onLinesChange: (lines: EditorLine[]) => void;
  /** The amount input of each line (`draftLineTotals`). */
  parsed: readonly (InvoiceLineAmountInput | null)[];
  rounding?: InvoiceRounding;
  taxCategories: { code: SalesTaxCategoryCode; name: string; isActive: boolean }[];
  /** The date whose tax rules apply: 1% is a choice from 2027-04-01 (02 §3). */
  taxDate: string;
  pricesIncludeTax: boolean;
  /** A document's lines have a date (取引年月日); a template's do not. */
  withDate: boolean;
  compact?: boolean;
  /** A document can contain print-only lines with no amount or tax category. */
  allowTextLines?: boolean;
  itemSuggestions?: readonly string[];
  items?: readonly InvoiceItemValues[] | undefined;
  taxRules?: InvoiceFormOptions["taxRules"];
  supplier?: boolean;
  orderQuantities?: OrderQuantity[];
  order?: boolean;
  controls?: React.ReactNode;
  fieldError: (field: string) => string | undefined;
  ruleProblems: ReadonlyMap<number, string>;
}) {
  const nextKey = useRef(0);
  const [applied, setApplied] = useState(new Map<string, AppliedItem>());
  const suggestions = itemSuggestions.filter((name) => !items.some((item) => item.name === name));

  const typedName = useRef("");

  function enterName(line: EditorLine, event: React.ChangeEvent<HTMLInputElement>) {
    const name = event.currentTarget.value;
    const type = (event.nativeEvent as InputEvent).inputType;
    // A candidate picked from the list replaces the text at once; typed text has an input type.
    const item =
      !type || type === "insertReplacementText"
        ? items.find((item) => item.name === name)
        : undefined;
    typedName.current = item ? "" : line.key;
    if (!item) {
      changeLine(line.key, { name });
      return;
    }
    applyItem(line, item);
    setFocusId(`${idPrefix}-line-${line.key}-quantity`);
  }

  /** Typed names wait for the end of the input: 「保守」 may be the start of 「保守点検」. */
  function leaveName(line: EditorLine) {
    if (typedName.current !== line.key) return;
    typedName.current = "";
    const text = line.name.trim();
    const item =
      items.find((item) => item.name === text) ??
      items.find((item) => item.code !== null && item.code === text);
    if (item) applyItem(line, item);
  }

  function applyItem(line: EditorLine, item: InvoiceItemValues) {
    const result = invoiceItemValues(item, line, {
      taxDate,
      pricesIncludeTax,
      supplier,
      taxRules,
      previous: applied.get(line.key),
    });
    if (result) setApplied(new Map(applied).set(line.key, result));
    changeLine(line.key, { name: item.name, ...result?.values });
  }
  const [focusId, setFocusId] = useState<string | null>(null);
  const [showExtras, setShowExtras] = useState(false);

  useEffect(() => {
    if (!focusId) return;
    document.getElementById(focusId)?.focus();
    setFocusId(null);
  }, [focusId]);

  function changeLine(key: string, patch: Partial<EditorLine>) {
    onLinesChange(lines.map((line) => (line.key === key ? { ...line, ...patch } : line)));
  }

  function addLine(discount: boolean, kind: "amount" | "text" = "amount") {
    if (lines.length >= MAX_LINES) return;
    nextKey.current += 1;
    const key = `added-${nextKey.current}`;
    const line = blankEditorLine(key, lines[0]?.taxCategoryCode ?? "sales_10");
    line.kind = kind;
    if (discount) {
      line.name = "値引き";
      line.unitPrice = "-";
    }
    onLinesChange([...lines, line]);
    setFocusId(`${idPrefix}-line-${key}-${discount ? "price" : "name"}`);
  }

  function removeLine(key: string) {
    if (applied.has(key)) {
      const remaining = new Map(applied);
      remaining.delete(key);
      setApplied(remaining);
    }
    onLinesChange(lines.filter((line) => line.key !== key));
  }

  const extrasHaveErrors = lines.some((_, index) =>
    Boolean(fieldError(`lines.${index}.unit`) || fieldError(`lines.${index}.date`)),
  );
  const withUnit = !compact || showExtras || extrasHaveErrors;
  const showDate = withDate && withUnit;
  const grid = compact
    ? showDate
      ? COMPACT_DATED_GRID
      : COMPACT_UNDATED_GRID
    : withDate
      ? DATED_GRID
      : UNDATED_GRID;
  const compactColumns = showDate
    ? {
        name: "lg:col-start-2",
        quantity: "lg:col-start-3",
        unit: "lg:col-start-4",
        price: "lg:col-start-5",
        tax: "lg:col-start-6",
        amount: "lg:col-start-7",
        remove: "lg:col-start-8",
      }
    : {
        name: "lg:col-start-1",
        quantity: "lg:col-start-2",
        unit: "lg:col-start-3",
        price: "lg:col-start-4",
        tax: "lg:col-start-5",
        amount: "lg:col-start-6",
        remove: "lg:col-start-7",
      };
  return (
    <section
      aria-labelledby={`${idPrefix}-lines`}
      className={
        order
          ? "flex flex-col gap-2 [&_button]:min-h-11 [&_button]:min-w-11 [&_input]:min-h-11 [&_select]:min-h-11"
          : "flex flex-col gap-2"
      }
    >
      <div className="flex flex-wrap items-baseline gap-x-3">
        <h2 id={`${idPrefix}-lines`} className="text-[15px] font-extrabold">
          明細
        </h2>
        {!order && <p className="text-[12px] text-muted">マイナスで値引き</p>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {controls}
        {compact ? (
          <>
            <Button
              variant="ghost"
              size="sm"
              aria-expanded={withUnit}
              onClick={() => setShowExtras(!showExtras)}
              disabled={extrasHaveErrors}
              className="lg:hidden"
            >
              {withUnit ? "日付・単位を隠す" : "日付・単位を表示"}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              aria-expanded={showDate}
              onClick={() => setShowExtras(!showExtras)}
              disabled={extrasHaveErrors}
              className="max-lg:hidden"
            >
              {showDate ? "日付を隠す" : "日付を表示"}
            </Button>
          </>
        ) : null}
      </div>
      <div
        aria-hidden="true"
        className={`hidden rounded-t-lg bg-surface-2 px-3 py-2 text-[11px] font-bold text-muted lg:grid ${grid} lg:gap-x-2.5`}
      >
        {showDate ? <span>日付</span> : null}
        <span>品名</span>
        <span className="text-right">数量</span>
        <span>単位</span>
        <span className="text-right">単価（{pricesIncludeTax ? "税込" : "税抜"}・円）</span>
        <span>税区分</span>
        <span className="text-right">金額（円）</span>
        <span />
      </div>
      <ol className="flex flex-col">
        {lines.map((line, index) => {
          const at = `${idPrefix}-line-${line.key}`;
          const row = index + 1;
          const input = parsed[index];
          const selected = items.some((item) => item.name === line.name)
            ? applied.get(line.key)
            : undefined;
          const amount = input ? lineAmount(input.quantity, input.unitPrice, rounding) : null;
          const lineError = (name: string) => fieldError(`lines.${index}.${name}`);
          const taxProblem = lineError("taxCategoryCode") ?? ruleProblems.get(index);
          const label = (text: string, htmlFor: string) => (
            <label htmlFor={htmlFor} className="text-[11px] font-bold text-muted lg:sr-only">
              {row} 行目の{text}
            </label>
          );
          const errorText = (message: string | undefined) =>
            message ? (
              <p role="alert" className="text-[12px] font-bold text-danger">
                {message}
              </p>
            ) : null;
          return (
            <li
              key={line.key}
              className={`relative grid gap-y-2 border-b border-border lg:items-start ${!input && line.kind !== "text" ? "opacity-60 focus-within:opacity-100" : ""} ${compact ? `grid-cols-[minmax(0,0.7fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,0.9fr)] gap-x-1 px-1 py-2 lg:px-3 lg:py-3 ${grid} lg:gap-x-2.5` : `grid-cols-2 gap-x-2.5 px-3 py-3 md:grid-cols-6 ${grid}`}`}
            >
              <div
                className={`flex min-w-0 flex-col gap-1 ${line.kind === "text" ? `col-span-4 pr-9 lg:col-span-6 ${showDate ? "lg:col-start-2" : compact ? compactColumns.name : "lg:col-start-1"}` : compact ? `col-span-4 pr-9 lg:col-span-1 lg:pr-0 ${compactColumns.name}` : withDate ? "col-span-2 md:col-span-4 lg:col-span-1" : "col-span-2 md:col-span-6 lg:col-span-1"}`}
              >
                {label(line.kind === "text" ? "テキスト行" : "品名", `${at}-name`)}
                <input
                  id={`${at}-name`}
                  className="control"
                  list={
                    items.length > 0 || suggestions.length > 0
                      ? `${idPrefix}-item-suggestions`
                      : undefined
                  }
                  value={line.name}
                  maxLength={200}
                  aria-invalid={lineError("name") ? true : undefined}
                  onChange={(event) => enterName(line, event)}
                  onBlur={() => leaveName(line)}
                />
                {errorText(lineError("name"))}
              </div>
              {line.kind === "text" ? (
                <>
                  {showDate ? (
                    <div className="col-span-2 flex min-w-0 flex-col gap-1 lg:col-span-1 lg:col-start-1">
                      {label("日付（任意）", `${at}-date`)}
                      <input
                        id={`${at}-date`}
                        type="date"
                        className="control"
                        value={line.date ?? ""}
                        aria-invalid={lineError("date") ? true : undefined}
                        onChange={(event) =>
                          changeLine(line.key, { date: event.currentTarget.value })
                        }
                      />
                      {errorText(lineError("date"))}
                    </div>
                  ) : null}
                  <div
                    className={`absolute right-1 top-2 flex items-start justify-end lg:static ${showDate ? "lg:col-start-8" : "lg:col-start-7"}`}
                  >
                    <button
                      type="button"
                      onClick={() => removeLine(line.key)}
                      disabled={lines.length <= 1}
                      aria-label={`${row} 行目を消す`}
                      className="inline-flex min-h-10 min-w-10 items-center justify-center rounded-lg text-[18px] text-muted hover:bg-black/5 hover:text-text disabled:opacity-30"
                    >
                      ×
                    </button>
                  </div>
                </>
              ) : (
                <>
                  {showDate ? (
                    <div
                      className={`flex min-w-0 flex-col gap-1 ${compact ? "col-span-2 lg:col-span-1 lg:col-start-1" : "md:col-span-2 lg:order-first lg:col-span-1"}`}
                    >
                      {label("日付（任意）", `${at}-date`)}
                      <input
                        id={`${at}-date`}
                        type="date"
                        className="control"
                        value={line.date ?? ""}
                        aria-invalid={lineError("date") ? true : undefined}
                        onChange={(event) =>
                          changeLine(line.key, { date: event.currentTarget.value })
                        }
                      />
                      {errorText(lineError("date"))}
                    </div>
                  ) : null}
                  <div
                    className={`flex min-w-0 flex-col gap-1 ${compact ? `col-span-1 ${compactColumns.quantity}` : ""}`}
                  >
                    {label("数量", `${at}-quantity`)}
                    <input
                      id={`${at}-quantity`}
                      className="control num text-right"
                      inputMode="decimal"
                      autoComplete="off"
                      value={line.quantity}
                      aria-invalid={lineError("quantity") ? true : undefined}
                      onChange={(event) =>
                        changeLine(line.key, { quantity: event.currentTarget.value })
                      }
                    />
                    {line.orderLineId && orderQuantities && (
                      <span className="text-xs text-muted break-words">
                        残り {orderQuantities.find((r) => r.id === line.orderLineId)?.remaining}
                        {line.unit}
                      </span>
                    )}
                    {errorText(lineError("quantity"))}
                  </div>
                  {compact || withUnit ? (
                    <div
                      className={`flex min-w-0 flex-col gap-1 ${compact ? `col-span-2 lg:col-span-1 ${compactColumns.unit}` : ""} ${compact && !withUnit ? "hidden lg:flex" : ""}`}
                    >
                      {label("単位", `${at}-unit`)}
                      <input
                        id={`${at}-unit`}
                        className="control"
                        value={line.unit}
                        maxLength={20}
                        placeholder="式"
                        aria-invalid={lineError("unit") ? true : undefined}
                        onChange={(event) =>
                          changeLine(line.key, { unit: event.currentTarget.value })
                        }
                      />
                      {errorText(lineError("unit"))}
                    </div>
                  ) : null}
                  <div
                    className={`flex min-w-0 flex-col gap-1 ${compact ? `col-span-1 ${compactColumns.price}` : ""}`}
                  >
                    {label(`単価（${pricesIncludeTax ? "税込" : "税抜"}・円）`, `${at}-price`)}
                    <MoneyInput
                      id={`${at}-price`}
                      allowNegative
                      unitPrice
                      value={line.unitPrice}
                      aria-invalid={lineError("unitPrice") ? true : undefined}
                      onValueChange={(text) => changeLine(line.key, { unitPrice: text })}
                    />
                    {selected?.notice && !line.unitPrice && (
                      <p className="text-xs break-words">{selected.notice}</p>
                    )}
                    {errorText(lineError("unitPrice"))}
                  </div>
                  <div
                    className={`flex min-w-0 flex-col gap-1 ${compact ? `col-span-1 ${compactColumns.tax}` : ""}`}
                  >
                    {label("税区分", `${at}-tax`)}
                    <select
                      id={`${at}-tax`}
                      className="control"
                      value={line.taxCategoryCode}
                      aria-invalid={taxProblem ? true : undefined}
                      onChange={(event) =>
                        changeLine(line.key, { taxCategoryCode: event.currentTarget.value })
                      }
                    >
                      {taxCategories
                        .filter(({ code }) =>
                          offersTaxCategory(code, taxDate, line.taxCategoryCode),
                        )
                        .map((category) => (
                          <option key={category.code} value={category.code}>
                            {category.isActive ? category.name : `${category.name}（無効）`}
                          </option>
                        ))}
                    </select>
                    {errorText(taxProblem)}
                  </div>
                  <div
                    className={`flex min-w-0 flex-col gap-1 lg:justify-center ${compact ? `col-span-1 ${compactColumns.amount}` : ""}`}
                  >
                    <span className="text-[11px] font-bold text-muted lg:sr-only">
                      {row} 行目の金額（円）
                    </span>
                    <span
                      className={`num min-h-10 content-center text-right font-bold ${compact ? "text-[11px] lg:text-[14px]" : "text-[14px]"}`}
                    >
                      {amount === null ? "—" : formatYenDisplay(amount)}
                    </span>
                  </div>
                  <div
                    className={`flex items-start justify-end ${compact ? `absolute right-1 top-2 lg:static ${compactColumns.remove}` : ""}`}
                  >
                    <button
                      type="button"
                      onClick={() => removeLine(line.key)}
                      disabled={lines.length <= 1}
                      aria-label={`${row} 行目を消す`}
                      className="inline-flex min-h-10 min-w-10 items-center justify-center rounded-lg text-[18px] text-muted hover:bg-black/5 hover:text-text disabled:opacity-30"
                    >
                      ×
                    </button>
                  </div>
                </>
              )}
            </li>
          );
        })}
      </ol>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" onClick={() => addLine(false)} disabled={lines.length >= MAX_LINES}>
          ＋ 行を追加
        </Button>
        <Button variant="ghost" onClick={() => addLine(true)} disabled={lines.length >= MAX_LINES}>
          ＋ 値引きを追加
        </Button>
        {allowTextLines ? (
          <Button
            variant="ghost"
            onClick={() => addLine(false, "text")}
            disabled={lines.length >= MAX_LINES}
          >
            ＋ テキスト行を追加
          </Button>
        ) : null}
        {lines.length >= MAX_LINES ? (
          <span className="text-[12px] text-muted">行は {MAX_LINES} 行までです</span>
        ) : null}
      </div>
      {items.length > 0 || suggestions.length > 0 ? (
        <datalist id={`${idPrefix}-item-suggestions`}>
          {items.map((item) => (
            <option
              key={item.name}
              value={item.name}
              label={[item.code, itemPriceLabel(item), item.unit].filter(Boolean).join(" ")}
            />
          ))}
          {suggestions.map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
      ) : null}
    </section>
  );
}

/** 集計 (18 §8): per rate 「10% 対象 125,005 円 / 消費税 12,500 円」, then 合計. */
export function InvoiceTotalsSummary({
  totals,
  pricesIncludeTax,
  hasDate,
  noDateText,
  compact = false,
}: {
  totals: InvoiceTotals | null;
  pricesIncludeTax: boolean;
  /** The date the rates are taken on is set. */
  hasDate: boolean;
  /** Said while there is no date. */
  noDateText: string;
  /** Rate details for the invoice form's sticky bottom bar; its total is shown beside it. */
  compact?: boolean;
}) {
  return (
    <section
      aria-label={compact ? "税率ごとの内訳" : "集計"}
      aria-live="polite"
      className={
        compact
          ? "flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1 text-[11px]"
          : "flex flex-col gap-1.5 border-t border-border pt-3 text-[14px] md:ml-auto md:w-[min(460px,100%)]"
      }
    >
      {!hasDate ? (
        <p className="text-[13px] text-muted">{noDateText}</p>
      ) : totals === null ? (
        <p className="text-[13px] font-bold text-danger">
          税率の規則がない税区分があるため集計できません。行の税区分か 設定 › 税区分
          を確かめてください
        </p>
      ) : (
        <>
          {totals.rates.map((rate) => (
            <div
              key={rate.taxCategoryCode}
              className={
                compact
                  ? "flex flex-wrap items-baseline gap-x-1"
                  : "flex flex-wrap items-baseline justify-between gap-x-4"
              }
            >
              <span>
                {invoiceRateLabel(rate)}
                {rate.taxable ? ` 対象${pricesIncludeTax ? "（税込）" : ""}` : ""}
              </span>
              <span className="num">
                {formatYenDisplay(pricesIncludeTax ? rate.amountInclusive : rate.amountExclusive)}{" "}
                円
                {rate.taxable ? (
                  <span className={`${compact ? "ml-1" : "ml-3"} text-muted`}>
                    消費税 {formatYenDisplay(rate.taxAmount)} 円
                  </span>
                ) : null}
              </span>
            </div>
          ))}
          {!compact ? (
            <div className="flex items-baseline justify-between gap-4 border-t border-border pt-2">
              <span className="font-bold">合計</span>
              <span className="num text-[20px] font-extrabold">
                {formatYenDisplay(totals.total)} 円
              </span>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}

/** 会計 of an invoice (18 §8): 売上の科目 (収益の科目) and セグメント. */
