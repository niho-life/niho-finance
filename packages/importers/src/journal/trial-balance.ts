import { sum, type Money } from "@niho-finance/ledger";
import { cellAt, findHeaderRow, headerKey, readAmountCell } from "../csv/cells";
import { rowFailure } from "../csv/rows";
import { isBlankRow } from "@niho-finance/ledger";
import { readFile } from "./file";
import { SUSPENSE_ACCOUNTS } from "./mapping";

export interface SourceTrialBalanceRow {
  row: number;
  account: string;
  subAccount: string | null;
  opening: Money;
  debit: Money;
  credit: Money;
  closing: Money;
  isTotal: boolean;
}
const amounts = ["opening", "debit", "credit", "closing"] as const;
// freee: 「2026年-期首」 and 「2027年-03月31日」.
const opening = /前期繰越|期首残高|繰越残高|開始残高|^(\d{4}年-)?期首$/;
/** The title of the file, not a company whose name happens to hold the word. */
const incomeStatement = /^(?:(?:残高)?試算表[:(])?損益計算書(?=$|[^\p{L}])/u;
const closingDate = /^\d{4}年-\d{1,2}月\d{1,2}日$/;
const previous = /前月繰越/;
/**
 * Computed rows among the accounts: 合計・小計, a group's 計 and the profit of each stage. A bare 計
 * is not enough (会計 …): a row left out by mistake would hide a difference.
 */
const computed =
  /(合計|小計)$|(資産|負債|資本|売上高?|原価|仕入高?|費用?|収益|損益|債権|債務|預金|借入金)計$|^(売上総|営業|経常|税引前当期純|当期純|当期)(損益|利益|損失)(金額)?$/;
const computedTypes = ["合計", "合計行", "小計", "小計行", "集計", "集計行", "計", "計行"];
export type TrialBalanceColumns = ReturnType<typeof guess>;

function guess(keys: string[]) {
  const index = (match: RegExp) => keys.findIndex((key) => match.test(key));
  // 借方残高 is not the movement, and two candidates (借方金額・借方合計) need the user's choice.
  const movement = (side: string) => {
    const found = keys.flatMap((key, i) =>
      key.includes(side) && !/残高|繰越|期首|期末/.test(key) ? [i] : [],
    );
    return found.length === 1 ? found[0]! : -1;
  };
  // Two dates are two periods side by side (比較): the user chooses.
  const dates = keys.flatMap((key, i) => (closingDate.test(key) ? [i] : []));
  const closing = dates.length === 1 ? dates[0]! : index(/期末残高|当期残高|^期末$/);
  const account = keys.findIndex((key) => key.includes("科目") && !/補助|コード|番号/.test(key));
  return {
    // freee leaves the name over its accounts empty.
    account: account < 0 && dates.length ? keys.indexOf("") : account,
    subAccount: index(/補助科目/),
    opening: keys.findIndex((key) => opening.test(key) && !previous.test(key)),
    debit: movement("借方"),
    credit: movement("貸方"),
    closing:
      closing >= 0
        ? closing
        : keys.findIndex(
            (key) =>
              key.includes("残高") &&
              !/借方|貸方/.test(key) &&
              !opening.test(key) &&
              !previous.test(key),
          ),
    rowType: index(/行の種類|行種類|行区分|行種別|行タイプ|^種類$|^区分$/),
  };
}

export function parseTrialBalanceFile(
  file: string | Uint8Array,
  options: { columns?: Partial<TrialBalanceColumns>; excludedRows?: readonly number[] } = {},
) {
  const { table, failures, fileHash } = readFile(file);
  const rows: SourceTrialBalanceRow[] = [];
  const excluded: { row: number; name: string }[] = [];
  const index = findHeaderRow(
    table,
    (keys) => {
      const columns = { ...guess(keys), ...options.columns };
      const over = amounts.map((key) => readAmountCell(keys[columns[key]] ?? "").kind);
      return (
        // A title row may be as wide as the table, but it has no names over the amounts; a row of
        // the table has amounts there. One of the names may be empty when the columns were chosen.
        over.includes("invalid") &&
        !over.includes("amount") &&
        columns.account >= 0 &&
        (columns.debit >= 0 || columns.credit >= 0 || columns.opening >= 0 || columns.closing >= 0)
      );
    },
    20,
  );
  const columns = { ...guess((table[index] ?? []).map(headerKey)), ...options.columns };
  const lastColumn = Math.max(...amounts.map((key) => columns[key]));
  // 損益計算書 starts every period at 0 and may have no column that says so.
  const needed = table
    .slice(0, Math.max(index, 0))
    .some((row) => incomeStatement.test(headerKey(row.find((cell) => cell.trim()) ?? "")))
    ? amounts.filter((key) => key !== "opening")
    : amounts;
  const result = {
    rows,
    failures,
    fileHash,
    headerRow: index + 1,
    columns,
    excluded,
    headers: table[index] ?? table.find((row) => !isBlankRow(row)) ?? [],
  };
  if (failures.length) return result;
  if (index < 0 || columns.account < 0 || needed.some((key) => columns[key] < 0)) {
    failures.push(
      rowFailure(
        Math.max(1, index + 1),
        "科目・期首・借方・貸方・期末の列を確認してください",
        table[index] ?? [],
      ),
    );
    return result;
  }
  // freee: a heading 「有価証券」 is closed by 「有価証券 計」.
  const grouped = !result.headers[columns.account]?.trim();
  const headings = new Set<string>();
  for (let i = index + 1; i < table.length; i++) {
    const cells = table[i]!;
    if (isBlankRow(cells)) continue;
    // A heading (資産の部) may be shorter than the table; an account's row may not.
    if (cells.every((cell, at) => at === columns.account || !cell.trim())) {
      headings.add(cellAt(cells, columns.account).trim());
      continue;
    }
    if (options.excludedRows?.includes(i + 1)) {
      excluded.push({ row: i + 1, name: cellAt(cells, columns.account).trim() });
      continue;
    }
    if (cells.length <= lastColumn) {
      failures.push(rowFailure(i + 1, "列数が不足しています", cells));
      continue;
    }
    const cell = (key: keyof typeof columns) => cellAt(cells, columns[key]).trim();
    const name = (key: "account" | "subAccount") => cell(key).replace(/^[[［\s]+|[\]］\s]+$/gu, "");
    const account = name("account");
    const subAccount = name("subAccount") || null;
    const accountName = headerKey(account);
    const isTotal =
      computed.test(accountName) ||
      computedTypes.includes(headerKey(cell("rowType"))) ||
      (grouped && account.endsWith(" 計") && headings.delete(account.slice(0, -2)));
    const row: SourceTrialBalanceRow = {
      row: i + 1,
      account,
      subAccount,
      isTotal,
      opening: 0n,
      debit: 0n,
      credit: 0n,
      closing: 0n,
    };
    let invalid = !account && !isTotal;
    for (const key of amounts) {
      const amount = readAmountCell(cell(key));
      if (amount.kind === "amount") row[key] = amount.value;
      if (amount.kind === "invalid") invalid = true;
    }
    if (SUSPENSE_ACCOUNTS.includes(accountName))
      row.isTotal ||= !row.opening && !row.closing && row.debit === row.credit;
    if (invalid) failures.push(rowFailure(i + 1, "科目または金額が正しくありません", cells));
    else rows.push(row);
  }
  // An account listed with its 補助科目 below it: the account's own row is their total. When the
  // two differ there is no telling which to believe, so nothing is compared.
  const byAccount = new Map<string, SourceTrialBalanceRow[]>();
  for (const row of rows) {
    if (row.isTotal) continue;
    byAccount.set(row.account, [...(byAccount.get(row.account) ?? []), row]);
  }
  for (const group of byAccount.values()) {
    const own = group.filter((row) => !row.subAccount);
    const subs = group.filter((row) => row.subAccount);
    if (!own.length || !subs.length) continue;
    if (
      own.length === 1 &&
      amounts.every((key) => sum(subs.map((row) => row[key])) === own[0]![key])
    )
      own[0]!.isTotal = true;
    else
      failures.push(
        rowFailure(
          own[0]!.row,
          "科目の行と補助科目の内訳の合計が違います。補助科目を含まない残高試算表を使ってください",
          table[own[0]!.row - 1]!,
        ),
      );
  }
  if (!rows.length && !excluded.length && !failures.length)
    failures.push(rowFailure(index + 1, "試算表の明細がありません", table[index]!));
  return result;
}
