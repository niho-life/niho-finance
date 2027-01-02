import type { JournalImportInput } from "../../src";
import { freeeBook } from "../../../importers/test/fixtures/journal/freee";
export const header =
  "日付,伝票番号,借方勘定科目,借方金額,借方税区分,借方税額,貸方勘定科目,貸方金額,摘要,決算";
export const throughDate = "2026-06-30";
const balanceHeader = "科目,期首残高,借方,貸方,期末残高";
export function fixture(exclusive: boolean): JournalImportInput {
  const rows = Array.from({ length: 40 }, (_, i) => {
    const date = i === 0 ? "2026/06/30" : "2026/05/01";
    const no = i < 2 ? "1" : exclusive ? String(i + 1) : "";
    const tax = i < 2 ? "課対仕入10%区分80%" : i < 4 ? "課対仕入軽減8%" : "課対仕入10%";
    const gross = i === 2 || i === 3 ? 1080 : 1100;
    const amount = exclusive ? (i < 2 ? 1020 : 1000) : gross;
    const taxAmount = i === 2 || i === 3 ? 80 : 100;
    const line = [
      date,
      no,
      "消耗品費",
      amount,
      tax,
      taxAmount,
      "現金",
      gross,
      "備品",
      i === 0 ? "決算" : "",
    ].join(",");
    return exclusive
      ? `${line}\n${date},${no || i + 1},仮払消費税,${gross - amount},対象外,0,,,,`
      : line;
  });
  // Each tax line shares its date and number with its body.
  const journal = rows;
  const expenses = exclusive ? 40040 : 43960;
  const balance = [
    balanceHeader,
    "現金,100000,0,43960,56040",
    "資本金,100000,0,0,100000",
    `消耗品費,0,${expenses},0,${expenses}`,
    ...(exclusive ? ["仮払消費税,0,3920,0,3920"] : []),
  ];
  return {
    file: { fileName: "仕訳.csv", bytes: [header, ...journal].join("\n") },
    throughDate,
    trialBalances: [{ fileName: "試算表.csv", bytes: balance.join("\n") }],
  };
}

/** A year of a fictional shop, as the three files freee writes. */
export function freeeFixture(exclusive: boolean): JournalImportInput {
  const { journal, balanceSheet, incomeStatement } = freeeBook(exclusive);
  return {
    file: { fileName: "仕訳帳 freee汎用形式.csv", bytes: journal },
    throughDate: "2027-03-31",
    trialBalances: [
      { fileName: "試算表：貸借対照表.csv", bytes: balanceSheet },
      { fileName: "試算表：損益計算書.csv", bytes: incomeStatement },
    ],
  };
}
