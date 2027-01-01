import { parseStatementDate } from "./fields";
import type { GenericCsvConfig } from "../types";
import {
  statementEnd,
  cellAt,
  findHeaderRow,
  headerKey,
  readAmountCell,
  statementDateOf,
} from "./cells";

export { headerKey } from "./cells";

type DirectionValues = NonNullable<GenericCsvConfig["directionValues"]>;
type Columns = GenericCsvConfig["columns"];

export function defaultDirectionValues(): DirectionValues {
  return {
    deposit: ["入金", "入", "預入", "お預入れ", "受取"],
    withdrawal: ["出金", "出", "支払", "支払い", "お支払", "引出", "お引出し", "払出"],
    ignore: [],
  };
}

export function knownDirectionValues(words: string[]): DirectionValues | undefined {
  const defaults = defaultDirectionValues();
  const deposit = words.filter((word) => defaults.deposit.includes(word));
  const withdrawal = words.filter((word) => defaults.withdrawal.includes(word));
  if (deposit.length || withdrawal.length) return { deposit, withdrawal, ignore: [] };
  return undefined;
}

export function directionMappingError(values: DirectionValues): string | null {
  if (!values.deposit.length && !values.withdrawal.length)
    return "入金か出金の区分を指定してください";
  const seen = new Set<string>();
  for (const words of [values.deposit, values.withdrawal, values.ignore]) {
    const keys = new Set(words.map(headerKey));
    if (keys.has("")) return "空の区分は指定できません";
    for (const key of keys) {
      if (seen.has(key)) return "同じ区分を複数の項目に指定しています";
      seen.add(key);
    }
  }
  return null;
}

interface Mapping {
  headerRows?: number;
  columns: Partial<Columns>;
}

/** The statement lines: a total or a note without a date says nothing about the directions. */
function* datedRows(table: string[][], { headerRows = 1, columns }: Mapping) {
  for (const row of table.slice(headerRows)) {
    if (statementDateOf(row, columns) !== null) yield row;
  }
}

/** Up to ten words of `columns.direction`; the ones not assigned yet come first. */
export function directionValuesOf(
  table: string[][],
  mapping: Mapping,
  assigned?: DirectionValues,
): string[] {
  const column = mapping.columns.direction;
  if (column === undefined) return [];
  const known = new Set(assigned ? Object.values(assigned).flat().map(headerKey) : []);
  const pending = new Set<string>();
  const values = new Set<string>();
  for (const row of datedRows(table, mapping)) {
    const key = headerKey(cellAt(row, column));
    if (!key) continue;
    if (values.size < 10) values.add(key);
    if (!known.has(key)) pending.add(key);
    if (pending.size === 10) break;
  }
  return [...new Set([...pending, ...values])].slice(0, 10);
}

const labels = {
  date: ["日付", "取引日", "年月日", "利用日", "勘定日", "お取引日", "処理日", "取扱日", "記帳日"],
  description: ["摘要", "内容", "取引内容", "お取り扱い内容", "利用店", "利用先", "明細"],
  withdrawal: ["出金", "お支払金額", "支払金額", "支払い金額", "引出", "お引出し", "払出"],
  deposit: ["入金", "預入", "お預り金額", "預かり金額", "お預入れ"],
  amount: ["金額", "取引金額"],
  balance: ["残高", "差引残高"],
  counterparty: ["相手", "振込人", "取引先", "依頼人"],
  direction: ["入出金", "入払区分", "入出金区分", "取引区分", "入出区分"],
};
function matches(key: string, field: keyof typeof labels): boolean {
  // 「入出金額」 is a signed amount: neither a direction nor one of the two sides.
  if (field === "direction" && key.includes("額")) return false;
  if ((field === "deposit" || field === "withdrawal") && key.includes("入出金")) return false;
  return labels[field].some((word) => key.includes(word));
}

function dateColumns(keys: string[]) {
  const date = keys.findIndex((key) => matches(key, "date"));
  if (date >= 0) return { date };
  const year = keys.findIndex((key) => key.includes("年"));
  const month = keys.findIndex((key) => key.includes("月"));
  const day = keys.findIndex((key) => key.includes("日"));
  return year >= 0 && month >= 0 && day >= 0 && new Set([year, month, day]).size === 3
    ? { date: year, month, day }
    : null;
}

/**
 * The column that says 入金 / 出金: one named so whose words are known, then one whose few words
 * include both, then one only named so (its words may be codes).
 */
function directionCandidate(table: string[][], mapping: Mapping, excluded: readonly number[]) {
  const header = (table[(mapping.headerRows ?? 1) - 1] ?? []).map(headerKey);
  const words = new Map<number, Set<string>>();
  header.forEach((key, column) => {
    if (matches(key, "direction")) words.set(column, new Set());
  });
  const named = new Set(words.keys());
  for (const row of datedRows(table, mapping)) {
    for (const [column, cell] of row.entries()) {
      const key = headerKey(cell);
      if (!key) continue;
      const values = words.get(column) ?? new Set();
      if (values.size <= 6 || named.has(column)) words.set(column, values.add(key));
    }
  }
  const defaults = defaultDirectionValues();
  const has = (values: Set<string>, side: "deposit" | "withdrawal") =>
    defaults[side].some((word) => values.has(word));
  let best: { column: number; rank: number } | null = null;
  for (const [column, values] of words) {
    if (excluded.includes(column)) continue;
    const rank = named.has(column)
      ? has(values, "deposit") || has(values, "withdrawal")
        ? 3
        : 1
      : values.size <= 6 && has(values, "deposit") && has(values, "withdrawal")
        ? 2
        : 0;
    if (rank > (best?.rank ?? 0)) best = { column, rank };
  }
  if (!best) return null;
  const { column } = best;
  return {
    column,
    values: directionValuesOf(table, {
      ...mapping,
      columns: { ...mapping.columns, direction: column },
    }),
  };
}

/** A direction column left out of the mapping while every amount reads as 入金 (or as 出金). */
export function findUnmappedDirection(
  table: string[][],
  config: Mapping & Pick<GenericCsvConfig, "ignoredDirectionColumns">,
) {
  const { amount, direction, deposit, withdrawal } = config.columns;
  if (direction !== undefined || (deposit !== undefined && withdrawal !== undefined)) return null;
  const amounts = amount ?? deposit ?? withdrawal;
  if (amounts === undefined) return null;
  let readable = false;
  for (const row of datedRows(table, config)) {
    const cell = readAmountCell(cellAt(row, amounts));
    if (cell.kind !== "amount") continue;
    if (cell.value < 0n) return null;
    readable = true;
  }
  if (!readable) return null;
  return directionCandidate(table, config, [amounts, ...(config.ignoredDirectionColumns ?? [])]);
}

/** Keep partial guesses for the editor when a required column still needs a choice. */
export function guessGenericColumns(table: string[][]) {
  const hasAmountHeader = (keys: string[]) =>
    keys.some(
      (key) =>
        matches(key, "amount") ||
        matches(key, "deposit") ||
        matches(key, "withdrawal") ||
        matches(key, "balance"),
    );
  const index = findHeaderRow(
    table,
    (keys) => dateColumns(keys) !== null && hasAmountHeader(keys),
    20,
  );
  const header = index >= 0 ? index : findHeaderRow(table, hasAmountHeader, 20);
  if (header < 0) return null;
  const headerRows = header + 1;
  const keys = table[header]!.map(headerKey);
  const columns: Partial<Columns> = { ...dateColumns(keys) };
  if (columns.date === undefined) {
    const candidates = keys.flatMap((key, column) => {
      if (
        /番号|コード|^(no\.?|id)$/i.test(key) ||
        hasAmountHeader([key]) ||
        matches(key, "description") ||
        matches(key, "counterparty") ||
        matches(key, "direction")
      )
        return [];
      const values = table
        .slice(headerRows, statementEnd(table, headerRows, [column]))
        .map((row) => cellAt(row, column).trim())
        .filter(Boolean);
      if (!values.length || !values.every((value) => parseStatementDate(value))) return [];
      return [{ column, digits: values.every((value) => /^\d+$/.test(value.normalize("NFKC"))) }];
    });
    // 数字だけの列は番号かもしれない。区切りのある日付を優先し、決まらなければ選んでもらう。
    const clear = candidates.filter((candidate) => !candidate.digits);
    const choices = clear.length ? clear : candidates;
    if (choices.length === 1) columns.date = choices[0]!.column;
  }
  const end = statementEnd(table, headerRows, [
    columns.date ?? null,
    columns.month ?? null,
    columns.day ?? null,
  ]);
  /** `null` for a column with other text, else whether it has an amount. */
  const hasAmount = (column: number): boolean | null => {
    let found = false;
    for (let row = headerRows; row < end; row++) {
      const cell = readAmountCell(cellAt(table[row]!, column));
      if (cell.kind === "invalid") return null;
      if (cell.kind === "amount") found = true;
    }
    return found;
  };
  // A blank side is mapped too: the saved mapping must read the next file, which may have it.
  const split = (field: "deposit" | "withdrawal") => {
    let blank = -1;
    for (const [column, key] of keys.entries()) {
      if (!matches(key, field) || matches(key, "direction")) continue;
      if (matches(key, "deposit") && matches(key, "withdrawal")) continue;
      const found = hasAmount(column);
      if (found) return column;
      if (found === false && blank < 0) blank = column;
    }
    return blank;
  };
  const deposit = split("deposit");
  const withdrawal = split("withdrawal");
  const amount = keys.findIndex(
    (key) =>
      matches(key, "amount") &&
      !matches(key, "balance") &&
      !matches(key, "deposit") &&
      !matches(key, "withdrawal") &&
      !matches(key, "direction"),
  );
  const both = deposit >= 0 && withdrawal >= 0 && (hasAmount(deposit) || hasAmount(withdrawal));
  if (both || amount < 0) {
    if (deposit >= 0) columns.deposit = deposit;
    if (withdrawal >= 0) columns.withdrawal = withdrawal;
  } else {
    columns.amount = amount;
    // A signed amount needs no direction column, whatever the other columns say.
    const candidate = findUnmappedDirection(table, { headerRows, columns });
    if (candidate) columns.direction = candidate.column;
  }
  for (const field of ["balance", "description", "counterparty"] as const) {
    const column = keys.findIndex(
      (key, index) => !Object.values(columns).includes(index) && matches(key, field),
    );
    if (column >= 0) columns[field] = column;
  }
  const result: {
    headerRows: number;
    columns: Partial<Columns>;
    directionValues?: DirectionValues;
  } = { headerRows, columns };
  if (columns.direction !== undefined) {
    const values = knownDirectionValues(directionValuesOf(table, { headerRows, columns }));
    if (values) result.directionValues = values;
  }
  return result;
}

export function guessGenericConfig(
  table: string[][],
  guess = guessGenericColumns(table),
): GenericCsvConfig | null {
  if (!guess) return null;
  const { date, description, amount, deposit, withdrawal } = guess.columns;
  if (
    date === undefined ||
    description === undefined ||
    (amount === undefined && deposit === undefined && withdrawal === undefined)
  )
    return null;
  return { ...guess, columns: { ...guess.columns, date, description } };
}
