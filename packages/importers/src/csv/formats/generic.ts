import type { Money } from "@niho-finance/ledger";
import type {
  CsvFormat,
  GenericCsvConfig,
  ParsedStatement,
  RowFailure,
  WalletTransactionDraft,
} from "../../types";
import { statementEnd, cellAt, headerKey, readAmountCell, statementDateOf } from "../cells";
import { normalizeText } from "../fields";
import { directionMappingError } from "../guess";
import { csvDraft, rowFailure } from "../rows";
import { isBlankRow } from "@niho-finance/ledger";
import type { StatementOrder } from "../order";

/** 汎用: any statement CSV, read with the column mapping saved on the wallet (12-imports §3.1). */

interface GenericColumns {
  date: number;
  month: number | null;
  day: number | null;
  direction: number | null;
  description: number;
  amount: number | null;
  deposit: number | null;
  withdrawal: number | null;
  balance: number | null;
  counterparty: number | null;
}

const ORDERS: readonly unknown[] = ["asc", "desc", "auto"] satisfies StatementOrder[];
/** Header rows skipped when a saved mapping has none (the screen's default). */
const DEFAULT_HEADER_ROWS = 1;

/** A column index: a non-negative integer, or `null` when not mapped (`undefined` / `null`). */
function optionalColumn(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new RangeError("列の番号は 0 以上の整数で指定してください");
  }
  return value;
}

function requiredColumn(value: unknown, message: string): number {
  const column = optionalColumn(value);
  if (column === null) throw new RangeError(message);
  return column;
}

/**
 * Checks a column mapping. The db layer validates it with Zod first, so a failure here is a bug:
 * it throws a `RangeError` (with an owner-facing message) instead of returning a result. Fields
 * a saved mapping may lack (`headerRows`, `order`) take their defaults.
 */
function validateConfig(config: GenericCsvConfig | null): {
  headerRows: number;
  columns: GenericColumns;
  invertSign: boolean;
} {
  if (config === null) throw new RangeError("汎用の形式には列の対応が要ります");
  const headerRows: unknown = config.headerRows ?? DEFAULT_HEADER_ROWS;
  if (typeof headerRows !== "number" || !Number.isSafeInteger(headerRows) || headerRows < 0) {
    throw new RangeError("ヘッダ行の数は 0 以上の整数で指定してください");
  }
  const order: unknown = config.order ?? "auto";
  if (!ORDERS.includes(order)) {
    throw new RangeError("並びは 自動・古い順・新しい順 のどれかを選んでください");
  }
  const { columns } = config;
  const mapped: GenericColumns = {
    month: optionalColumn(columns.month),
    day: optionalColumn(columns.day),
    direction: optionalColumn(columns.direction),
    date: requiredColumn(columns.date, "日付の列を選んでください"),
    description: requiredColumn(columns.description, "摘要の列を選んでください"),
    amount: optionalColumn(columns.amount),
    deposit: optionalColumn(columns.deposit),
    withdrawal: optionalColumn(columns.withdrawal),
    balance: optionalColumn(columns.balance),
    counterparty: optionalColumn(columns.counterparty),
  };
  const split = mapped.deposit !== null || mapped.withdrawal !== null;
  if (mapped.amount !== null && split) {
    throw new RangeError("金額（符号付き）と出金・入金は、どちらか一方だけを選んでください");
  }
  if (mapped.amount === null && !split) {
    throw new RangeError("金額（符号付き）か、出金・入金の列を選んでください");
  }
  if ((mapped.month === null) !== (mapped.day === null)) {
    throw new RangeError("月と日の列を両方選んでください");
  }
  if (
    mapped.direction !== null &&
    (mapped.amount === null || config.invertSign || mapped.direction === mapped.amount)
  ) {
    throw new RangeError("入出金の区分は金額の列と組み合わせてください");
  }
  config.ignoredDirectionColumns?.forEach(optionalColumn);
  if (config.directionValues) {
    const error = directionMappingError(config.directionValues);
    if (error) throw new RangeError(error);
  }
  return { headerRows, columns: mapped, invertSign: config.invertSign === true };
}

type Read<T> = { ok: true; value: T } | { ok: false; reason: string };

function readSignedAmount(
  cells: readonly string[],
  columns: GenericColumns,
  invertSign: boolean,
): Read<Money> {
  if (columns.amount !== null) {
    const amount = readAmountCell(cellAt(cells, columns.amount));
    if (amount.kind !== "amount") return { ok: false, reason: "金額が読めません" };
    return { ok: true, value: invertSign ? -amount.value : amount.value };
  }
  const deposit = columns.deposit === null ? null : readAmountCell(cellAt(cells, columns.deposit));
  const withdrawal =
    columns.withdrawal === null ? null : readAmountCell(cellAt(cells, columns.withdrawal));
  if (deposit?.kind === "invalid" || withdrawal?.kind === "invalid") {
    return { ok: false, reason: "金額が読めません" };
  }
  if (deposit?.kind !== "amount" && withdrawal?.kind !== "amount") {
    return { ok: false, reason: "金額が読めません" };
  }
  const depositValue = deposit?.kind === "amount" ? deposit.value : 0n;
  const withdrawalValue = withdrawal?.kind === "amount" ? withdrawal.value : 0n;
  return { ok: true, value: depositValue - withdrawalValue };
}

function readBalance(cells: readonly string[], column: number | null): Read<Money | null> {
  if (column === null) return { ok: true, value: null };
  const balance = readAmountCell(cellAt(cells, column));
  switch (balance.kind) {
    case "blank":
      return { ok: true, value: null };
    case "invalid":
      return { ok: false, reason: "残高が読めません" };
    case "amount":
      return { ok: true, value: balance.value };
  }
}

function parse(table: string[][], config: GenericCsvConfig | null): ParsedStatement {
  const { headerRows, columns, invertSign } = validateConfig(config);
  const requiredLength =
    Math.max(...Object.values(columns).filter((column): column is number => column !== null)) + 1;
  const rows: WalletTransactionDraft[] = [];
  const failures: RowFailure[] = [];
  const values = config?.directionValues;
  const deposit = new Set(values?.deposit.map(headerKey));
  const withdrawal = new Set(values?.withdrawal.map(headerKey));
  const ignore = new Set(values?.ignore.map(headerKey));
  let ignoredCount = 0;
  let directionError: string | undefined;

  const end = statementEnd(table, headerRows, [columns.date, columns.month, columns.day]);
  for (const [index, cells] of table.entries()) {
    if (index >= end) break;
    const rowNumber = index + 1;
    if (index < headerRows || isBlankRow(cells)) continue;
    const word = columns.direction === null ? "" : cellAt(cells, columns.direction).trim();
    const key = headerKey(word);
    if (columns.direction !== null && ignore.has(key)) {
      ignoredCount++;
      continue;
    }
    const short = cells.length < requiredLength;
    const shortReason = `列が足りません（${requiredLength} 列が要ります）`;
    const txnDate = statementDateOf(cells, {
      date: columns.date,
      ...(columns.month === null || columns.day === null
        ? {}
        : { month: columns.month, day: columns.day }),
    });
    if (txnDate === null) {
      failures.push(rowFailure(rowNumber, short ? shortReason : "日付が読めません", cells));
      continue;
    }
    let outgoing = false;
    if (columns.direction !== null) {
      outgoing = withdrawal.has(key);
      const amount = readAmountCell(cellAt(cells, columns.amount!));
      let problem: string | null = null;
      if (!outgoing && !deposit.has(key)) {
        problem = key ? `区分「${word}」が入金か出金か分かりません` : "区分がありません";
        directionError ??= key
          ? `区分「${word}」を入金・出金・取り込まない から選んでください`
          : `区分が空の行があります。${rowNumber} 行目を確かめてください`;
      } else if (!outgoing && amount.kind === "amount" && amount.value < 0n) {
        problem = "区分と金額の符号が合いません";
        directionError ??= problem;
      }
      if (problem) {
        failures.push(rowFailure(rowNumber, problem, cells));
        continue;
      }
    }
    if (short) {
      failures.push(rowFailure(rowNumber, shortReason, cells));
      continue;
    }
    const amount = readSignedAmount(cells, columns, invertSign);
    if (!amount.ok) {
      failures.push(rowFailure(rowNumber, amount.reason, cells));
      continue;
    }
    const balance = readBalance(cells, columns.balance);
    if (!balance.ok) {
      failures.push(rowFailure(rowNumber, balance.reason, cells));
      continue;
    }
    const counterparty =
      columns.counterparty === null ? "" : normalizeText(cellAt(cells, columns.counterparty));
    rows.push(
      csvDraft(
        {
          txnDate,
          amount: outgoing && amount.value > 0n ? -amount.value : amount.value,
          descriptionRaw: normalizeText(cellAt(cells, columns.description)),
          counterpartyRaw: counterparty || null,
          balanceAfter: balance.value,
        },
        cells,
        rowNumber,
      ),
    );
  }

  return {
    format: "generic",
    rows,
    failures,
    ...(columns.direction !== null ? { ignoredCount } : {}),
    ...(directionError ? { directionError } : {}),
    warnings: [],
    openingBalance: null,
    closingBalance: null,
    period: null,
  };
}

export const generic: CsvFormat = {
  key: "generic",
  label: "汎用",
  walletKinds: ["bank", "card", "other"],
  detect: () => false,
  parse,
};
