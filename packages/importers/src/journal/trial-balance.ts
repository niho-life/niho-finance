import { sum, type Money } from "@niho-finance/ledger";
import { cellAt, findHeaderRow, headerKey, readAmountCell } from "../csv/cells";
import { rowFailure } from "../csv/rows";
import { isBlankRow } from "../csv/table";
import { readFile } from "./file";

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
const opening = /前期繰越|期首残高|繰越残高|開始残高|^期首$/;
const previous = /前月繰越/;
/** Computed rows among the accounts: 合計・小計 and the profit of each stage. */
const computed =
  /(合計|小計|計)$|^(売上総|営業|経常|税引前当期純|当期純|当期)(損益|利益|損失)(金額)?$/;
function guess(keys: string[]) {
  const index = (match: RegExp) => keys.findIndex((key) => match.test(key));
  const closing = index(/期末残高|当期残高|^期末$/);
  return {
    account: keys.findIndex((key) => key.includes("科目") && !/補助|コード|番号/.test(key)),
    subAccount: index(/補助科目/),
    opening: keys.findIndex((key) => opening.test(key) && !previous.test(key)),
    debit: index(/借方/),
    credit: index(/貸方/),
    closing:
      closing >= 0
        ? closing
        : keys.findIndex(
            (key) => key.includes("残高") && !opening.test(key) && !previous.test(key),
          ),
    rowType: index(/行の種類|行種類|行区分|行種別|行タイプ|^種類$|^区分$/),
  };
}

export function parseTrialBalanceFile(file: string | Uint8Array) {
  const { table, failures, fileHash } = readFile(file);
  const rows: SourceTrialBalanceRow[] = [];
  const index = findHeaderRow(
    table,
    (keys) => {
      const columns = guess(keys);
      return (
        columns.account >= 0 &&
        (columns.debit >= 0 || columns.credit >= 0 || columns.opening >= 0 || columns.closing >= 0)
      );
    },
    20,
  );
  const columns = guess((table[index] ?? []).map(headerKey));
  const result = { rows, failures, fileHash, headerRow: index + 1, columns };
  if (failures.length) return result;
  if (index < 0 || columns.account < 0 || amounts.some((key) => columns[key] < 0)) {
    failures.push(
      rowFailure(
        Math.max(1, index + 1),
        "科目・期首・借方・貸方・期末の列を確認してください",
        table[index] ?? [],
      ),
    );
    return result;
  }
  for (let i = index + 1; i < table.length; i++) {
    const cells = table[i]!;
    if (isBlankRow(cells)) continue;
    const cell = (key: keyof typeof columns) => cellAt(cells, columns[key]).trim();
    const name = (key: "account" | "subAccount") => cell(key).replace(/^[[［\s]+|[\]］\s]+$/gu, "");
    const account = name("account");
    const subAccount = name("subAccount") || null;
    const isTotal =
      computed.test(headerKey(account)) || /合計|小計|集計|^計行$/.test(cell("rowType"));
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
    if (invalid) failures.push(rowFailure(i + 1, "科目または金額が正しくありません", cells));
    else rows.push(row);
  }
  // An account listed with its 補助科目 below it: the account's own row is their total.
  const byAccount = new Map<string, SourceTrialBalanceRow[]>();
  for (const row of rows) {
    if (row.isTotal) continue;
    byAccount.set(row.account, [...(byAccount.get(row.account) ?? []), row]);
  }
  for (const group of byAccount.values()) {
    const own = group.filter((row) => !row.subAccount);
    const subs = group.filter((row) => row.subAccount);
    if (own.length !== 1 || !subs.length) continue;
    if (amounts.every((key) => sum(subs.map((row) => row[key])) === own[0]![key]))
      own[0]!.isTotal = true;
  }
  if (!rows.length && !failures.length)
    failures.push(rowFailure(index + 1, "試算表の明細がありません", table[index]!));
  return result;
}
