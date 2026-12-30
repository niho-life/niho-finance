import { it, expect } from "vitest";
import { convertSourceEntries, parseJournalFile, parseTrialBalanceFile, reconcile } from "../src";
import {
  accounts,
  balanceHeader,
  cashTable,
  costTable,
  cash,
  cost,
  context,
  header,
  purchase,
  mapping,
} from "./fixtures/journal/book";

it.each(["前期繰越", "期首残高", "繰越残高", "開始残高"])(
  "20行目の見出し、符号、合計 %s",
  (opening) => {
    const text =
      "試算表\n".repeat(19) +
      balanceHeader.replace("前期繰越", opening).replace("期末残高", "残高") +
      "\n [ 現金 ] , [小口] ,-1,△2,▲3,（4）,\n他,,0,0,0,0,合計行\n小計,,0,0,0,0,";
    const result = parseTrialBalanceFile(text);
    expect(result.failures).toEqual([]);
    expect(result.headerRow).toBe(20);
    expect(result.rows[0]).toMatchObject({
      account: "現金",
      subAccount: "小口",
      opening: -1n,
      debit: -2n,
      credit: -3n,
      closing: -4n,
      isTotal: false,
    });
    expect(result.rows.slice(1).map((row) => row.isTotal)).toEqual([true, true]);
    expect(parseTrialBalanceFile("表\n" + text).failures).toHaveLength(1);
  },
);
it("前月繰越と不正な金額を拒否", () => {
  expect(parseTrialBalanceFile(cashTable.replace("前期繰越", "前月繰越")).failures).toHaveLength(1);
  expect(parseTrialBalanceFile(cashTable.replace("901", "1.5")).failures[0]?.rowNumber).toBe(2);
});
const ctx = context();
const entries = convertSourceEntries(
  parseJournalFile(header + "\n" + purchase).entries,
  mapping,
  ctx,
).entries;
const opening = [{ accountId: cash, amount: 2000n }];
const tables = [cashTable, costTable].map((file) => parseTrialBalanceFile(file).rows);
it("2表の照合と税区分別の集計", () => {
  const result = reconcile(entries, tables, opening, mapping, ctx.accounts);
  expect(result.matched).toBe(true);
  expect(result.taxTotals.get("purchase_10")).toEqual({ amount: 1099n, taxAmount: 99n });
});
it("1円の差と開始残高の差", () => {
  const changed = parseTrialBalanceFile(cashTable.replace("1099,901", "1098,902"));
  const result = reconcile(
    entries,
    [changed.rows, tables[1]!],
    [{ accountId: cash, amount: 1998n }],
    mapping,
    ctx.accounts,
  );
  expect(result.matched).toBe(false);
  expect(result.differences).toEqual([{ account: "現金", debit: 0n, credit: 1n, closing: -1n }]);
  expect(result.openingDifferences).toEqual([{ accountId: cash, difference: -2n }]);
});
it("片方だけの科目を返す", () => {
  const extra = parseTrialBalanceFile(balanceHeader + "\n普通預金,,0,50,50,0,");
  const result = reconcile(entries, [tables[0]!, extra.rows], opening, mapping, ctx.accounts);
  expect(result.matched).toBe(false);
  expect(result.onlyInTable).toEqual(["普通預金"]);
  expect(result.onlyInJournal).toEqual(["消耗品費"]);
});
it("統合前に旧科目を照合し、期首は統合する", () => {
  const merged = { accounts: [...mapping.accounts, { account: "小口現金", accountId: cash }] };
  const text = [header, purchase, purchase.replace("現金", "小口現金").replace(",1,", ",2,")].join(
    "\n",
  );
  const converted = convertSourceEntries(parseJournalFile(text).entries, merged, ctx);
  const table = parseTrialBalanceFile(
    cashTable + "\n小口現金,,500,0,1099,-599,\n消耗品費,,0,2198,0,2198,",
  );
  const check = () =>
    reconcile(
      converted.entries,
      [table.rows],
      [{ accountId: cash, amount: 2500n }],
      merged,
      ctx.accounts,
    );
  expect(check().matched).toBe(true);
  table.rows[0]!.credit += 1n;
  table.rows[2]!.credit -= 1n;
  expect(check().differences.map((d) => d.credit)).toEqual([-1n, 1n]);
  expect(check().openingDifferences).toEqual([]);
  expect(converted.entries[0]?.entry.lines[0]?.accountId).toBe(cost);
});
it("貸方が通常側の科目", () => {
  const text = header + "\n2026/4/1,1,現金,100,,,売上高 その他,100,,,売上";
  const converted = convertSourceEntries(parseJournalFile(text).entries, mapping, ctx);
  const table = parseTrialBalanceFile(
    balanceHeader + "\n現金,,0,100,0,100,\n売上高 その他,,0,0,100,100,",
  );
  expect(reconcile(converted.entries, [table.rows], [], mapping, ctx.accounts).matched).toBe(true);
});
it("補助科目だけの対応で期首を集計し、未対応は一致にしない", () => {
  const withSub = {
    accounts: mapping.accounts.map((a) =>
      a.accountId === cash ? { ...a, subAccount: "小口" } : a,
    ),
  };
  expect(reconcile(entries, tables, opening, withSub, ctx.accounts).matched).toBe(true);
  const missing = { accounts: withSub.accounts.filter((a) => a.accountId !== cash) };
  const result = reconcile(entries, tables, opening, missing, ctx.accounts);
  expect(result.matched).toBe(false);
  expect(result.unmapped).toEqual(["現金"]);
});
it("補助科目の内訳があるときは、期首を補助科目ごとに比べる", () => {
  const banks = {
    accounts: ["A", "B"].map((name) => ({
      account: "普通預金",
      subAccount: name,
      accountId: cash,
      subAccountId: name,
    })),
  };
  const table = parseTrialBalanceFile(
    balanceHeader + "\n普通預金,A,200,0,0,200,\n普通預金,B,100,0,0,100,",
  );
  const book = (a: bigint, b: bigint) => [
    { accountId: cash, subAccountId: "A", amount: a },
    { accountId: cash, subAccountId: "B", partnerId: "bank", amount: b },
  ];
  expect(reconcile([], [table.rows], book(200n, 100n), banks, ctx.accounts).matched).toBe(true);
  const result = reconcile([], [table.rows], book(100n, 200n), banks, ctx.accounts);
  expect(result.matched).toBe(false);
  expect(result.openingDifferences).toEqual([]);
  expect(result.openingDetails).toEqual([
    { accountId: cash, subAccountId: "A", partnerId: null, table: 200n, book: 100n },
    { accountId: cash, subAccountId: "B", partnerId: null, table: 100n, book: 200n },
  ]);
});
it("動きの無い科目、0円の行、段階利益の行があっても一致する", () => {
  const extra = parseTrialBalanceFile(
    [
      balanceHeader,
      "資本金,,3000,0,0,3000,",
      "知らない科目,,0,0,0,0,",
      "営業利益,,0,0,1099,-1099,",
      "当期純損益金額,,0,0,1099,-1099,",
    ].join("\n"),
  );
  expect(extra.rows.map((row) => row.isTotal)).toEqual([false, false, true, true]);
  const capital = accounts.find((account) => account.name === "資本金")!;
  const result = reconcile(
    entries,
    [...tables, extra.rows],
    [...opening, { accountId: capital.id, amount: 3000n }],
    mapping,
    ctx.accounts,
  );
  expect(result).toMatchObject({ matched: true, onlyInTable: [], unmapped: [] });
});
it("補助科目の内訳がある科目を二重に数えない", () => {
  const table = parseTrialBalanceFile(
    balanceHeader +
      "\n現金,,2000,0,1099,901,\n現金,小口,500,0,1099,-599,\n現金,本店,1500,0,0,1500,",
  );
  expect(table.rows.map((row) => row.isTotal)).toEqual([true, false, false]);
  expect(reconcile(entries, [table.rows, tables[1]!], opening, mapping, ctx.accounts).matched).toBe(
    true,
  );
  // 1 円ずつ違う親と内訳は、足して合わせず失敗にする。
  const differs = parseTrialBalanceFile(
    balanceHeader + "\n現金,,2000,0,1098,902,\n現金,小口,0,0,1,-1,",
  );
  expect(differs.failures).toMatchObject([
    { rowNumber: 2, reason: expect.stringContaining("内訳の合計が違います") as string },
  ]);
});
it("税込の行から作る消費税行を、旧ソフトの科目名で照合する", () => {
  const exclusive = context("tax_exclusive");
  const renamed = {
    accounts: mapping.accounts.map((item) =>
      item.account === "仮払消費税" ? { ...item, account: "仮払消費税等" } : item,
    ),
  };
  const converted = convertSourceEntries(
    parseJournalFile(header + "\n" + purchase).entries,
    renamed,
    exclusive,
  );
  expect(converted.failures).toEqual([]);
  const table = parseTrialBalanceFile(
    cashTable + "\n消耗品費,,0,1000,0,1000,\n仮払消費税等,,0,99,0,99,",
  );
  expect(
    reconcile(converted.entries, [table.rows], opening, renamed, exclusive.accounts).matched,
  ).toBe(true);
});
it.each(["会計,,0,1,0,1,", "普通預金,,0,1,0,1,集計対象"])(
  "合計に似た名前・種類の行を捨てない %s",
  (row) => {
    const extra = parseTrialBalanceFile(balanceHeader + "\n" + row);
    expect(extra.rows[0]?.isTotal).toBe(false);
    expect(
      reconcile(entries, [...tables, extra.rows], opening, mapping, ctx.accounts).matched,
    ).toBe(false);
  },
);
it.each(["流動資産計", "売上高計", "販売費及び一般管理費計", "資産の部合計"])(
  "合計の行 %s",
  (name) => {
    expect(parseTrialBalanceFile(balanceHeader + `\n${name},,0,1,0,1,`).rows[0]?.isTotal).toBe(
      true,
    );
  },
);
it("残高の列を当期の動きと取り違えず、候補が 2 つなら列の指定を求める", () => {
  const both =
    "勘定科目,前期繰越,借方残高,貸方残高,借方金額,貸方金額,期末残高\n現金,0,0,0,100,100,0";
  expect(parseTrialBalanceFile(both).rows[0]).toMatchObject({ debit: 100n, credit: 100n });
  const twice = "勘定科目,前期繰越,借方金額,借方合計,貸方金額,期末残高\n現金,0,100,100,100,0";
  expect(parseTrialBalanceFile(twice).failures).toHaveLength(1);
  expect(parseTrialBalanceFile(twice, { columns: { debit: 2 } }).rows[0]?.debit).toBe(100n);
});
it("表の中で相殺される動きも、片方だけの科目として返す", () => {
  const extra = parseTrialBalanceFile(
    balanceHeader + "\n普通預金,本店,0,1,0,1,\n普通預金,支店,0,-1,0,-1,",
  );
  const result = reconcile(entries, [...tables, extra.rows], opening, mapping, ctx.accounts);
  expect(result).toMatchObject({ matched: false, onlyInTable: ["普通預金"] });
});
it("列が足りない行は失敗、見出しだけの短い行は飛ばす", () => {
  const text = cashTable + "\n普通預金,,0,0,0\n費用の部";
  expect(parseTrialBalanceFile(text).failures).toMatchObject([
    { rowNumber: 4, reason: "列数が不足しています" },
  ]);
});
it("見出しを推定できない表は、指定した列で読む", () => {
  const text = "試算表,,,,\n名称,開始,借入額,貸出額,終了\n現金,2000,0,1099,901";
  expect(parseTrialBalanceFile(text).failures).toHaveLength(1);
  const parsed = parseTrialBalanceFile(text, {
    columns: { account: 0, opening: 1, debit: 2, credit: 3, closing: 4 },
  });
  expect(parsed.failures).toEqual([]);
  expect(parsed.headerRow).toBe(2);
  expect(parsed.rows).toMatchObject([
    { account: "現金", opening: 2000n, debit: 0n, credit: 1099n, closing: 901n },
  ]);
});
it("税区分別の集計は、返品を差し引く", () => {
  const { entries } = convertSourceEntries(
    parseJournalFile(
      [
        header,
        "2026/4/1,1,消耗品費,1100,課対仕入内10%,100,現金,1100,,,購入",
        "2026/4/2,2,現金,550,,,消耗品費,550,課対仕入内10%,50,返品",
      ].join("\n"),
    ).entries,
    mapping,
    context(),
  );
  expect(
    reconcile(entries, [], [], mapping, context().accounts).taxTotals.get("purchase_10"),
  ).toEqual({
    amount: 550n,
    taxAmount: 50n,
  });
});
