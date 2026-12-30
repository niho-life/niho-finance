import { describe, it, expect } from "vitest";
import { sum, validateEntry } from "@niho-finance/ledger";
import { convertSourceEntries, parseJournalFile } from "../src";
import {
  cash,
  cost,
  sales,
  input,
  output,
  context,
  header,
  purchase,
  mapping,
  line,
  exportBook,
  date,
} from "./fixtures/journal/book";

function convert(text: string, ctx = context()) {
  const parsed = parseJournalFile(text);
  expect(parsed.failures).toEqual([]);
  return convertSourceEntries(parsed.entries, mapping, ctx);
}
const exclusive = context("tax_exclusive");
const separate = [
  header,
  "2026/4/1,1,消耗品費,1000,課対仕入別10%,,現金,1100,,,購入",
  "2026/4/1,1,仮払消費税,100,,, ,0,,,",
].join("\n");
describe("弥生形式の往復", () => {
  it("税込の記録税額を保つ", () => {
    const original = [line("debit", cost, 1099n, "purchase_10", 100n), line("credit", cash, 1099n)];
    const result = convert(exportBook(original));
    expect(result.failures).toEqual([]);
    const entry = result.entries[0]!.entry;
    expect(entry.entryDate).toBe(date);
    expect(entry.lines).toMatchObject(
      original.map(({ side, accountId, amount, taxAmount, taxCategoryCode }) => ({
        side,
        accountId,
        amount,
        taxAmount,
        taxCategoryCode,
        segmentId: "common",
      })),
    );
  });
  it("税抜の仮払・仮受を重ねない", () => {
    const original = [
      line("debit", cost, 1000n, "purchase_10", 100n),
      line("debit", input, 100n),
      line("credit", sales, 1000n, "sales_10", 100n),
      line("credit", output, 100n),
    ];
    const result = convert(exportBook(original), exclusive);
    expect(result.failures).toEqual([]);
    expect(result.entries[0]?.entry.lines).toMatchObject(
      original.map(({ accountId, amount, taxAmount }) => ({ accountId, amount, taxAmount })),
    );
  });
  it("経過措置を含む伝票は通常の仕入にせず失敗にし、対象外は na にする", () => {
    const original = [
      line("debit", cost, 1100n, "purchase_10_ni", 100n),
      line("credit", cash, 1100n, "sales_out"),
    ];
    const parsed = parseJournalFile(exportBook(original));
    expect(parsed.entries).toEqual([]);
    expect(parsed.failures).toMatchObject([
      { rowNumber: 1, reason: expect.stringContaining("経過措置") as string },
    ]);
    const outOfScope = exportBook([line("debit", cost, 1100n), original[1]!]);
    expect(convert(outOfScope).entries[0]?.entry.lines[1]?.taxCategoryCode).toBe("na");
  });
});
describe("税額", () => {
  it("税込・免税の空欄を補い、0は維持する", () => {
    const ctx = context();
    ctx.fiscalYear.consumptionTax = "exempt";
    const result = convert(
      [
        header,
        purchase.replace(",99,", ",,"),
        purchase.replace(",99,", ",0,").replace(",1,", ",2,"),
      ].join("\n"),
      ctx,
    );
    expect(result.filledTaxCount).toBe(1);
    expect(result.entries.map((e) => e.entry.lines[0]?.taxAmount)).toEqual([99n, 0n]);
  });
  it("税込では別記と消費税行を拒否", () => {
    expect(convert(separate).failures).toHaveLength(1);
    expect(convert(separate.replace("別", "")).failures).toHaveLength(1);
    expect(convert(header + "\n" + purchase.replace("内", "別")).failures).toHaveLength(1);
  });
  it.each(["内", ""])("税抜、税込の税額を保持し、空欄は失敗 %s", (mode) => {
    const text = header + "\n" + purchase.replace("内", mode);
    const result = convert(text, exclusive);
    expect(result.entries[0]?.entry.lines).toMatchObject([
      { amount: 1000n, taxAmount: 99n },
      { amount: 99n, accountId: input },
      { amount: 1099n },
    ]);
    expect(convert(text.replace(",99,", ",,"), exclusive).failures).toHaveLength(1);
  });
  it("経過措置80%の端数を切り捨てる", () => {
    const result = convert(header + "\n" + purchase.replace("10%", "10%区分80%"), exclusive);
    expect(result.entries[0]?.entry.lines).toMatchObject([
      { amount: 1020n, taxAmount: 99n },
      { amount: 79n, accountId: input },
      { amount: 1099n },
    ]);
    expect(
      convert(header + "\n" + purchase.replace("10%", "10%区分70%"), exclusive).failures,
    ).toHaveLength(1);
  });
  it.each(["別", ""])("複数税率の差を最大の本体行に配分 %s", (mode) => {
    const text = [
      header,
      `2026/4/1,1,消耗品費,1009,課対仕入${mode}10%,,現金,1660,,,購入`,
      `2026/4/1,1,消耗品費,509,課対仕入${mode}軽減8%,,,0,,,`,
      "2026/4/1,1,仮払消費税,142,,,,0,,,",
    ].join("\n");
    const result = convert(text, exclusive);
    expect(result.entries[0]?.entry.lines.map((l) => l.taxAmount)).toEqual([102n, 40n, 0n, 0n]);
    expect(
      convert(text.replace("142", "143").replace("1660", "1661"), exclusive).failures,
    ).toHaveLength(1);
    expect(
      convert(text.replace("142", "137").replace("1660", "1655"), exclusive).failures,
    ).toHaveLength(1);
  });
  it("別記でも、行に書かれた税額は変えない", () => {
    const rows = (tax: string, total: string) =>
      [
        header,
        `2026/4/1,1,消耗品費,1000,課対仕入別10%,99,現金,${total},,,購入`,
        `2026/4/1,1,消耗品費,500,課対仕入別10%,51,,0,,,`,
        `2026/4/1,1,仮払消費税,${tax},,,,0,,,`,
      ].join("\n");
    expect(
      convert(rows("150", "1650"), exclusive).entries[0]?.entry.lines.map((l) => l.taxAmount),
    ).toEqual([99n, 51n, 0n, 0n]);
    expect(convert(rows("140", "1640"), exclusive).failures).toMatchObject([
      { reason: expect.stringContaining("行の税額") as string },
    ]);
  });
  it.each(["100", ""])("別記の経過措置は、控除できる額で消費税行と照合する（税額 %s）", (tax) => {
    const rows = (body: string, paid: string) =>
      [
        header,
        `2026/4/1,1,消耗品費,${body},課対仕入別10%区分80%,${tax},現金,1100,,,購入`,
        `2026/4/1,1,仮払消費税,${paid},,,,0,,,`,
      ].join("\n");
    const result = convert(rows("1020", "80"), exclusive);
    expect(result.failures).toEqual([]);
    expect(result.entries[0]?.entry.lines).toMatchObject([
      { amount: 1020n, taxAmount: 100n, taxCategoryCode: "purchase_10_ni" },
      { amount: 80n, accountId: input },
      { amount: 1100n },
    ]);
    // Nothing kept back in the body: not what 経過措置 books.
    expect(convert(rows("1000", "100"), exclusive).failures).toHaveLength(1);
  });
  it("消費税だけの振替", () => {
    const result = convert(
      header + "\n2026/4/1,1,仮受消費税,120,,,仮払消費税,120,,,振替",
      exclusive,
    );
    expect(result.entries[0]?.entry.lines.map((l) => l.amount)).toEqual([120n, 120n]);
  });
  it("決算と台帳の検証", () => {
    const text = header + ",決算\n" + purchase + ",本決";
    expect(convert(text).entries[0]?.entry).toMatchObject({
      kind: "adjusting",
      sourceKind: "import",
    });
    expect(convert(text.replace("2026/4/1", "2026/3/31")).failures).toHaveLength(1);
    expect(convert(text.replace(",99,", ",1200,")).failures).toHaveLength(1);
  });
  it("未対応の名前と行数を返し、指定で解消する", () => {
    const row = purchase.replace("消耗品費", "架空費").replace("課対仕入内10%", "独自");
    const parsed = parseJournalFile(
      header.replace("摘要", "摘要,借方部門") + "\n" + row + ",別店\n" + row + ",別店",
    );
    const result = convertSourceEntries(parsed.entries, mapping, context());
    expect(result.missingAccounts).toEqual([{ name: "架空費", count: 2 }]);
    expect(result.missingDepartments).toEqual([{ name: "別店", count: 2 }]);
    expect(result.unknownTaxes).toEqual([{ name: "独自", count: 2 }]);
    expect(result.entries).toEqual([]);
    const fixed = convertSourceEntries(
      parsed.entries,
      {
        accounts: [
          ...mapping.accounts,
          { account: "架空費", accountId: cost, partnerId: "partner" },
        ],
        departments: new Map([["別店", "branch"]]),
        taxes: new Map([["独自", "purchase_10"]]),
      },
      context(),
    );
    expect(fixed.entries[0]?.entry.lines[0]).toMatchObject({
      segmentId: "branch",
      partnerId: "partner",
      taxAmount: 99n,
    });
  });
});
it("乱数の200伝票で税込総額と貸借を維持する", () => {
  let seed = 484n;
  const rows = [header];
  const amounts: bigint[] = [];
  for (let n = 1; n <= 200; n++) {
    seed = (seed * 16807n) % 2147483647n;
    const gross = (seed % 1000000n) + 100n;
    const tax = gross / 11n + (seed % 2n);
    const name = n % 2 ? "課対仕入内10%" : "課対仕入込10%区分80%";
    rows.push(`2026/4/1,${n},消耗品費,${gross},${name},${tax},現金,${gross},,,購入`);
    amounts.push(gross);
  }
  const result = convert(rows.join("\n"), exclusive);
  expect(result.failures).toEqual([]);
  expect(result.entries).toHaveLength(200);
  result.entries.forEach(({ entry }, index) => {
    expect(validateEntry(entry, exclusive).ok).toBe(true);
    for (const side of ["debit", "credit"])
      expect(sum(entry.lines.filter((l) => l.side === side).map((l) => l.amount))).toBe(
        amounts[index],
      );
  });
});
it("税額を再計算せず、逆側の税額は相殺しない", () => {
  const text = [
    header,
    "2026/4/1,1,消耗品費,1000,課対仕入別10%,,現金,1100,,,購入",
    "2026/4/1,1,仮払消費税,100,,,,0,,,",
    "2026/4/1,1,現金,550,,,消耗品費,500,課対仕入別10%,,返品",
    "2026/4/1,1,,0,,,仮払消費税,50,,,",
  ].join("\n");
  const result = convert(text, exclusive);
  expect(result.failures).toEqual([]);
  expect(
    result.entries[0]?.entry.lines.filter((l) => l.accountId === cost).map((l) => l.taxAmount),
  ).toEqual([100n, 50n]);
});
it("負額の行は、税区分・税額を科目と一緒に反対側へ移す", () => {
  const text = [
    header,
    "2026/4/1,1,消耗品費,-1100,課対仕入内10%,-100,現金,-1100,対象外,0,返品",
  ].join("\n");
  const result = convert(text);
  expect(result.failures).toEqual([]);
  expect(result.entries[0]?.entry.lines).toMatchObject([
    { side: "debit", accountId: cash, amount: 1100n, taxCategoryCode: "na" },
    {
      side: "credit",
      accountId: cost,
      amount: 1100n,
      taxCategoryCode: "purchase_10",
      taxAmount: 100n,
    },
  ]);
});
