import {
  abs,
  oppositeSide,
  sum,
  type CalendarDate,
  type Money,
  type Side,
} from "@niho-finance/ledger";
import {
  isTransitionalPurchase,
  YAYOI_COLUMN_COUNT,
  YAYOI_FLAGS as flags,
  YAYOI_TRANSITIONAL_MEMO,
} from "@niho-finance/reports";
import { cellAt, headerKey, readAmountCell } from "../csv/cells";
import { parseStatementDate } from "../csv/fields";
import { rowFailure } from "../csv/rows";
import { isBlankRow } from "@niho-finance/ledger";
import { sha256Hex } from "../hash";
import { readFile } from "./file";
import { SUSPENSE_ACCOUNTS } from "./mapping";
import { parseSourceTaxName, sourceDeductiblePercent } from "./tax";

export interface SourceLine {
  row: number;
  account: string;
  subAccount: string | null;
  department: string | null;
  partner: string | null;
  taxName: string;
  amount: Money;
  taxAmount: Money | null;
  description: string | null;
}
export interface SourceEntry {
  firstRow: number;
  lastRow: number;
  sourceNo: string | null;
  date: CalendarDate;
  adjusting: boolean;
  description: string;
  debits: SourceLine[];
  credits: SourceLine[];
}
export interface ParsedSourceEntry extends SourceEntry {
  fingerprint: string;
  occurrence: number;
}

const labels = {
  date: ["取引日", "日付", "発生日"],
  sourceNo: ["取引No", "伝票番号", "仕訳番号", "伝票No"],
  description: ["摘要"],
  adjusting: ["決算"],
  debitAccount: ["借方勘定科目"],
  debitSubAccount: ["借方補助科目"],
  debitDepartment: ["借方部門"],
  debitPartner: ["借方取引先"],
  debitTaxName: ["借方税区分"],
  debitInvoice: ["借方インボイス"],
  debitAmount: ["借方金額"],
  debitTaxAmount: ["借方税額", "借方消費税額", "借方税金額"],
  creditAccount: ["貸方勘定科目"],
  creditSubAccount: ["貸方補助科目"],
  creditDepartment: ["貸方部門"],
  creditPartner: ["貸方取引先"],
  creditTaxName: ["貸方税区分"],
  creditInvoice: ["貸方インボイス"],
  creditAmount: ["貸方金額"],
  creditTaxAmount: ["貸方税額", "貸方消費税額", "貸方税金額"],
};
type Label = keyof typeof labels;
type SideField = `${Side}${"Note" | "Item" | "Memo"}`;
/** `entryId`: what ties the rows of an entry together when it has no number. */
type Field = Label | SideField | "entryId";
export type JournalColumns = Partial<Record<Field, number>>;
export interface JournalFileOptions {
  format?: "yayoi" | "header";
  columns?: JournalColumns;
}
const required = ["date", "debitAccount", "debitAmount", "creditAccount", "creditAmount"] as const;
const yayoiColumns: JournalColumns = {
  sourceNo: 1,
  adjusting: 2,
  date: 3,
  debitAccount: 4,
  debitSubAccount: 5,
  debitDepartment: 6,
  debitTaxName: 7,
  debitAmount: 8,
  debitTaxAmount: 9,
  creditAccount: 10,
  creditSubAccount: 11,
  creditDepartment: 12,
  creditTaxName: 13,
  creditAmount: 14,
  creditTaxAmount: 15,
  description: 16,
};

const YAYOI_MEMO_COLUMN = 21;

/**
 * freee 会計 › 仕訳帳, 「freee汎用形式」 and 「（新）CSV」: the names of its columns, taken from real
 * exports. Its 補助科目 repeats the 取引先 or the 品目 of the same row, so it is not read.
 */
const freeeHeader: Readonly<Partial<Record<Field, string>>> = {
  date: "取引日",
  sourceNo: "仕訳番号",
  entryId: "仕訳ID",
  description: "取引内容",
  adjusting: "決算整理仕訳",
  debitAccount: "借方勘定科目",
  debitDepartment: "借方部門",
  debitPartner: "借方取引先名",
  debitTaxName: "借方税区分",
  debitAmount: "借方金額",
  debitTaxAmount: "借方税金額",
  debitNote: "借方備考",
  debitItem: "借方品目",
  debitMemo: "借方メモ",
  creditAccount: "貸方勘定科目",
  creditDepartment: "貸方部門",
  creditPartner: "貸方取引先名",
  creditTaxName: "貸方税区分",
  creditAmount: "貸方金額",
  creditTaxAmount: "貸方税金額",
  creditNote: "貸方備考",
  creditItem: "貸方品目",
  creditMemo: "貸方メモ",
};
const isFreee = (keys: readonly string[]) =>
  keys.includes("借方決算書表示名") && keys.includes("仕訳ID");
/** freee's import template, which is also what this app exports for freee. */
const isFreeeTemplate = (keys: readonly string[]) => keys.includes(headerKey("[表題行]"));
/** マネーフォワード クラウド会計 and Plus › 仕訳帳. */
const isMoneyForward = (keys: readonly string[]) => keys.includes("MF仕訳タイプ");
/** 「（新）CSV」 has every column of 「freee汎用形式」 but the 補助科目. */
const isFreeeNewCsv = (keys: readonly string[]) =>
  isFreee(keys) && keys.includes("借方勘定科目ショートカット1") && !keys.includes("借方補助科目名");

export function guessJournalColumns(header: readonly string[]): JournalColumns {
  const keys = header.map(headerKey);
  const columns: JournalColumns = {};
  if (isFreee(keys)) {
    for (const [field, name] of Object.entries(freeeHeader) as [Field, string][]) {
      const index = keys.indexOf(name);
      if (index >= 0) columns[field] = index;
    }
    return columns;
  }
  for (const field of Object.keys(labels) as Label[]) {
    const index = keys.findIndex(
      (key) =>
        labels[field].some((word) => key.includes(word)) &&
        !/コード|決算書|ショートカット/.test(key),
    );
    if (index >= 0) columns[field] = index;
  }
  return columns;
}

function fingerprint(entry: SourceEntry) {
  const lines = (items: SourceLine[]) =>
    items.map((line) => [
      headerKey(line.account),
      headerKey(line.subAccount ?? ""),
      line.amount.toString(),
      headerKey(line.taxName),
      headerKey(line.description ?? ""),
    ]);
  return sha256Hex(
    JSON.stringify([
      entry.date,
      lines(entry.debits),
      lines(entry.credits),
      headerKey(entry.description),
    ]),
  );
}

function addLine(
  entry: SourceEntry,
  row: number,
  side: Side,
  cell: (key: Field) => string,
  zeroTaxIsBlank: boolean,
) {
  const account = cell(`${side}Account`);
  const amount = readAmountCell(cell(`${side}Amount`));
  const tax = readAmountCell(cell(`${side}TaxAmount`));
  if (amount.kind === "invalid" || tax.kind === "invalid")
    return "金額または税額が正しくありません";
  const value = amount.kind === "amount" ? amount.value : null;
  const taxAmount = tax.kind === "amount" && (tax.value || !zeroTaxIsBlank) ? abs(tax.value) : null;
  if (value !== null && tax.kind === "amount" && value * tax.value < 0n)
    return "金額と税額の符号が異なります";
  if (!account) return (value ?? 0n) !== 0n || (taxAmount ?? 0n) !== 0n ? "科目がありません" : null;
  if (value === null) return "金額がありません";
  if (value === 0n) return "金額が0円です";
  // A negative amount goes to the other side with its own 科目・部門・税区分.
  const target =
    (value < 0n ? oppositeSide(side) : side) === "debit" ? entry.debits : entry.credits;
  const note = cell(`${side}Note`) || cell("description");
  const details = [note !== entry.description && note, cell(`${side}Item`), cell(`${side}Memo`)];
  // マネーフォワード states 経過措置 beside the 税区分; an empty cell is 適格.
  const invoice = cell(`${side}Invoice`);
  const taxName = [cell(`${side}TaxName`), sourceDeductiblePercent(invoice) !== null && invoice];
  target.push({
    row,
    account,
    subAccount: cell(`${side}SubAccount`) || null,
    department: cell(`${side}Department`) || null,
    partner: cell(`${side}Partner`) || null,
    taxName: taxName.filter(Boolean).join(" "),
    amount: abs(value),
    taxAmount,
    description: details.filter(Boolean).join(" ") || null,
  });
  return null;
}

/**
 * 諸口・複合 only tie the rows of an entry together: they go when they cancel out within it. One that
 * says anything else (a tax, a 補助科目 …) stays, and the user says what it is.
 */
function withoutSuspense(lines: SourceLine[]) {
  return lines.filter(
    (line) =>
      !SUSPENSE_ACCOUNTS.includes(headerKey(line.account)) ||
      !["", "対象外"].includes(headerKey(line.taxName)) ||
      line.taxAmount ||
      line.subAccount ||
      line.department ||
      line.partner,
  );
}
const amountOf = (lines: SourceLine[]) => sum(lines.map((line) => line.amount));

export function parseJournalFile(file: string | Uint8Array, options: JournalFileOptions = {}) {
  const { table, failures, fileHash } = readFile(file);
  const first = table.findIndex((row) => !isBlankRow(row));
  const header = table[first] ?? [];
  const format =
    options.format ??
    (options.columns || !/^\d{4}$/.test(cellAt(header, 0).trim()) ? "header" : "yayoi");
  const yayoi = format === "yayoi";
  const keys = header.map(headerKey);
  const guessedColumns = yayoi ? { ...yayoiColumns } : guessJournalColumns(header);
  const columns = yayoi ? { ...guessedColumns } : { ...guessedColumns, ...options.columns };
  const missingColumns = yayoi
    ? []
    : required
        .filter(
          (key) =>
            !Number.isInteger(columns[key]) || columns[key]! < 0 || columns[key]! >= header.length,
        )
        .map((key) => labels[key][0]!);
  const entries: ParsedSourceEntry[] = [];
  const result = {
    entries,
    failures,
    fileHash,
    format,
    guessedColumns,
    columns,
    missingColumns,
    /** The file may not tell a purchase without a qualified invoice from an ordinary one. */
    lacksTransitionalTax: !yayoi && isFreeeNewCsv(keys),
    /** The usual tax of a purchase under 経過措置 in this format is its creditable share only. */
    writesCreditableTax: !yayoi && (isFreee(keys) || isFreeeTemplate(keys)),
  };
  if (failures.length) return result;
  if (first < 0 || missingColumns.length) {
    failures.push(
      rowFailure(
        Math.max(1, first + 1),
        first < 0 ? "仕訳がありません" : `不足列：${missingColumns.join("、")}`,
        header,
      ),
    );
    return result;
  }
  const grouped: SourceEntry[] = [];
  const invalid = new Set<SourceEntry>();
  const numbered = new Map<string, SourceEntry>();
  // The マネーフォワード guide asks for 0 or nothing as the tax,
  // and lets any text mark 決算整理仕訳.
  const moneyForward = !yayoi && isMoneyForward(keys);
  let open: SourceEntry | undefined;
  const fail = (row: number, reason: string) =>
    failures.push(rowFailure(row, reason, table[row - 1]!));
  for (let index = first + (yayoi ? 0 : 1); index < table.length; index++) {
    const cells = table[index]!;
    if (isBlankRow(cells) && (!yayoi || cells.length === 1)) continue;
    const row = index + 1;
    const cell = (key: Field) => cellAt(cells, columns[key] ?? -1).trim();
    const flag = cellAt(cells, 0).trim();
    const continuation = yayoi && (flag === flags.middle || flag === flags.last);
    if (open && !continuation) {
      fail(open.firstRow, "伝票が閉じていません");
      invalid.add(open);
      open = undefined;
    }
    if (yayoi && cells.length !== YAYOI_COLUMN_COUNT) {
      if (open) invalid.add(open);
      fail(row, "25項目ではありません");
      continue;
    }
    if (
      yayoi &&
      (!Object.values(flags).some((value) => value === flag) || (continuation && !open))
    ) {
      fail(row, "識別フラグの並びが正しくありません");
      continue;
    }
    if (!yayoi && Object.values(columns).some((index) => index >= cells.length)) {
      fail(row, "列数が不足しています");
      continue;
    }
    const sourceNo = cell("sourceNo") || null;
    const date = cell("date") ? parseStatementDate(cell("date")) : continuation ? open?.date : null;
    // Some software starts the numbers again every month: the same number on another date is
    // another entry (each must balance on its own).
    const entryId = sourceNo ? null : cell("entryId");
    const numberKey =
      (sourceNo || entryId) && date ? JSON.stringify([sourceNo, entryId, date]) : null;
    const previous = yayoi ? open : numberKey ? numbered.get(numberKey) : undefined;
    const closing = headerKey(cell("adjusting"));
    const adjusting = moneyForward
      ? !["", "0", "false"].includes(closing)
      : ["中決", "本決", "決算", "決算整理仕訳", "1", "true", "○", "〇", "はい"].includes(closing);
    if (!date || (previous && date !== previous.date)) {
      if (previous) invalid.add(previous);
      fail(row, "日付が正しくないか、同じ伝票の中で異なります");
      continue;
    }
    if (yayoi && closing && !["本決", "中決"].includes(closing)) {
      if (previous) invalid.add(previous);
      fail(row, "決算欄が正しくありません");
      continue;
    }
    if (continuation && sourceNo && previous?.sourceNo && sourceNo !== previous.sourceNo) {
      if (previous) invalid.add(previous);
      fail(row, "伝票番号が異なります");
      continue;
    }
    const entry: SourceEntry = previous ?? {
      firstRow: row,
      lastRow: row,
      sourceNo,
      date,
      adjusting,
      description: "",
      debits: [],
      credits: [],
    };
    if (!previous) {
      grouped.push(entry);
      if (!yayoi && numberKey) numbered.set(numberKey, entry);
    }
    entry.lastRow = row;
    if (!yayoi) entry.adjusting ||= adjusting;
    entry.description ||= cell("debitNote") || cell("creditNote") || cell("description");
    for (const side of ["debit", "credit"] as const) {
      const reason = addLine(entry, row, side, cell, moneyForward);
      if (reason) {
        fail(row, reason);
        invalid.add(entry);
      }
    }
    if (yayoi && cellAt(cells, YAYOI_MEMO_COLUMN).includes(YAYOI_TRANSITIONAL_MEMO)) {
      if (!invalid.has(entry))
        fail(row, "経過措置の仕入を含む伝票です。どの行かを、この形式では判別できません");
      invalid.add(entry);
    }
    if (yayoi) open = flag === flags.first || flag === flags.middle ? entry : undefined;
  }
  if (open) {
    fail(open.firstRow, "伝票が閉じていません");
    invalid.add(open);
  }
  const counts = new Map<string, number>();
  for (const entry of grouped) {
    if (invalid.has(entry)) continue;
    const debits = withoutSuspense(entry.debits);
    const credits = withoutSuspense(entry.credits);
    if (debits.length && amountOf(debits) === amountOf(credits))
      Object.assign(entry, { debits, credits });
    if (!entry.debits.length || amountOf(entry.debits) !== amountOf(entry.credits)) {
      fail(entry.firstRow, "貸借の合計が一致しません");
      continue;
    }
    const key = fingerprint(entry);
    const occurrence = (counts.get(key) ?? 0) + 1;
    counts.set(key, occurrence);
    entries.push({ ...entry, fingerprint: key, occurrence });
  }
  if (!grouped.length && !failures.length) fail(first + 1, "仕訳がありません");
  // freee says 「（新）CSV」 leaves 経過措置 out, but real files have it: one such line settles it.
  result.lacksTransitionalTax &&= !entries.some(({ debits, credits }) =>
    [...debits, ...credits].some(({ taxName }) => {
      const tax = parseSourceTaxName(taxName, "debit");
      return "code" in tax && isTransitionalPurchase(tax.code);
    }),
  );
  return result;
}
