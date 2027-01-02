import { calculateProfit } from "../src/deal-profit";
// Requires features: deal-profit
import { describe, it, expect } from "vitest";
import { accrualReversalSourceId } from "@niho-finance/ledger";
import {
  allocate,
  documentSplits,
  entryAmounts,
  journalGroups,
  profitNumbers,
  purchaseBalance,
  splitAmount,
  type DocumentBasis,
} from "../src/deal-profit-math";

const exclusive = { accountingMethod: "tax_exclusive", consumptionTax: "general" };
const inclusive = { accountingMethod: "tax_inclusive", consumptionTax: "general" };
const exempt = { ...inclusive, consumptionTax: "exempt" };
const full = (dealId: string) => [{ dealId, amount: null, basisAmount: null }];
const doc = (id: string, net: bigint, total: bigint): DocumentBasis => ({
  id,
  net,
  total,
  sourceInvoiceId: null,
  recurringInvoiceId: null,
  consolidationSources: [],
});
describe("案件の粗利", () => {
  it("異なる税率の全額合算と一部合算を共通分母で配分する", () => {
    const a = doc("a", 100000n, 110000n),
      b = doc("b", 100000n, 100000n);
    const c: DocumentBasis = {
      ...doc("c", 200000n, 210000n),
      consolidationSources: [
        { sourceId: "a", basisAmount: null },
        { sourceId: "b", basisAmount: null },
      ],
    };
    const marks = new Map([
      ["a", full("A")],
      ["b", full("B")],
    ]);
    const split = (exempt: boolean) => documentSplits([a, b, c], marks, exempt).get("c")!.shares;
    expect(allocate(200000n, split(false)).map((p) => p.amount)).toEqual([100000n, 100000n]);
    expect(allocate(210000n, split(true)).map((p) => p.amount)).toEqual([110000n, 100000n]);
    c.consolidationSources[0]!.basisAmount = 55000n;
    expect(allocate(150000n, split(false)).map((p) => p.amount)).toEqual([50000n, 100000n]);
  });
  it("直接の印を優先し、残りを改訂前の見積書から引き継ぐ。循環は止める", () => {
    const a = doc("a", 100n, 110n);
    const b = { ...a, id: "b", sourceInvoiceId: "a" };
    const c = { ...a, id: "c", sourceInvoiceId: "b", recurringInvoiceId: "r" };
    const marks = new Map<
      string,
      ReturnType<typeof full> | { dealId: string; amount: bigint; basisAmount: bigint }[]
    >([
      ["a", full("A")],
      ["r", full("R")],
      ["c", [{ dealId: "C", amount: 30n, basisAmount: 100n }]],
    ]);
    expect(allocate(100n, documentSplits([a, b, c], marks, false).get("c")!.shares)).toEqual([
      { dealId: "C", amount: 30n },
      { dealId: "A", amount: 70n },
    ]);
    a.sourceInvoiceId = "b";
    expect(documentSplits([a, b], new Map(), false).get("a")!.shares[0]!.dealId).toBeNull();
  });
  it("書類の期で税込の基準額を判定し、課税期の書類へ引き継ぐ", () => {
    const a = doc("a", 100n, 110n);
    const b = { ...doc("b", 100n, 110n), sourceInvoiceId: "a" };
    const marks = new Map([["a", [{ dealId: "A", amount: 55n, basisAmount: 110n }]]]);
    const splits = documentSplits([a, b], marks, (d) => d.id === "a");
    expect(splits.get("a")!.needsReview).toBe(false);
    expect(allocate(100n, splits.get("b")!.shares).map((p) => p.amount)).toEqual([50n, 50n]);
  });
  it("端数は反対仕訳でも同じ案件に入り、額が変われば元の割合で分ける", () => {
    const marks = [
      { dealId: "A", amount: 1n, basisAmount: 3n },
      { dealId: "B", amount: 1n, basisAmount: 3n },
    ];
    const split = splitAmount(marks, 5n);
    expect(split.needsReview).toBe(true);
    expect(splitAmount(marks, 3n).needsReview).toBe(false);
    expect(allocate(5n, split.shares).map((p) => p.amount)).toEqual([2n, 2n, 1n]);
    expect(allocate(-5n, split.shares).map((p) => p.amount)).toEqual([-2n, -2n, -1n]);
  });
  it("期ごとの税と貸借を扱い、給与科目を除く", () => {
    const lines = [
      { side: "credit", amount: 110n, taxAmount: 10n, account: { kind: "revenue", code: "4040" } },
      { side: "debit", amount: 55n, taxAmount: 5n, account: { kind: "expense", code: "5100" } },
      { side: "debit", amount: 30n, taxAmount: 0n, account: { kind: "expense", code: "5215" } },
    ];
    expect(entryAmounts(exempt, lines)).toMatchObject({
      sales: 110n,
      netSales: 100n,
      cost: 55n,
      netCost: 50n,
    });
    expect(entryAmounts(inclusive, lines)).toMatchObject({
      sales: 100n,
      cost: 50n,
      grossCost: 55n,
    });
    expect(entryAmounts(exclusive, lines)).toMatchObject({ sales: 110n, cost: 55n });
    expect(
      entryAmounts(
        inclusive,
        lines.map((l) => ({ ...l, side: l.side === "debit" ? "credit" : "debit" })),
      ),
    ).toMatchObject({ sales: -100n, cost: -50n });
  });
  it("登録番号なしの半額請求は控除できない税を原価に含め、税込で発注残を引く", () => {
    const { cost, grossCost } = entryAmounts(exclusive, [
      {
        side: "debit",
        amount: 515000n,
        taxAmount: 50000n,
        account: { kind: "expense", code: "5100" },
      },
      { side: "debit", amount: 35000n, taxAmount: 0n, account: { kind: "asset", code: "1400" } },
    ]);
    expect(cost).toBe(515000n);
    expect(purchaseBalance(1100000n, 1000000n, 0n, grossCost, false)).toBe(500000n);
    expect(purchaseBalance(1100000n, 1000000n, 550000n, 0n, true)).toBe(550000n);
    expect(purchaseBalance(1100000n, 1000000n, 550000n, grossCost + 1n, false)).toBe(0n);
  });
  it("受注残・予定・完了と金額未定", () => {
    const input = {
      orders: [{ amount: 100n, taxAmount: 10n }],
      won: true,
      amount: 200n,
      sales: 55n,
      netSales: 50n,
      cost: 20n,
      purchase: 30n,
      plannedCost: 60n,
      completed: false,
      exempt: true,
    };
    expect(profitNumbers(input)).toMatchObject({
      order: 110n,
      outstanding: 55n,
      gross: 35n,
      forecast: 50n,
      forecastCost: 60n,
    });
    expect(profitNumbers({ ...input, completed: true })).toMatchObject({
      outstanding: 0n,
      purchase: 0n,
      forecast: 35n,
    });
    expect(profitNumbers({ ...input, orders: [], amount: null })).toMatchObject({
      order: null,
      outstanding: null,
      forecast: null,
    });
    expect(profitNumbers({ ...input, orders: [], won: false })).toMatchObject({
      order: null,
      outstanding: null,
      forecast: null,
    });
    expect(profitNumbers({ ...input, orders: [], exempt: false })).toMatchObject({
      order: 200n,
      outstanding: 150n,
      forecast: 145n,
    });
  });
  it("ひと続きの途中からでも双方向に広げ、日付と番号で元を決める", () => {
    const entry = (id: string, no: number) => ({
      id,
      no,
      entryDate: new Date("2027-01-01"),
      sourceKind: "manual",
      sourceId: null,
      reversalOfId: null,
      replacedById: null,
    });
    const rows = [
      { ...entry("x", 8), sourceId: accrualReversalSourceId("p") },
      { ...entry("p", 7), reversalOfId: "e" },
      entry("e", 6),
      { ...entry("b", 4), replacedById: "c" },
      entry("c", 5),
      { ...entry("a", 3), sourceKind: "wallet_txn", sourceId: "w" },
      { ...entry("z", 2), sourceKind: "wallet_txn", sourceId: "w" },
    ];
    const groups = journalGroups(rows, [
      ["a", "b"],
      ["c", "e"],
    ]);
    expect(groups.get("x")?.map((e) => e.id)).toEqual(["z", "a", "b", "c", "e", "p", "x"]);
    expect(groups.get("x")).toBe(groups.get("z"));
  });
});

it("見込みは原価と人件費の予定を別々に比較する", () => {
  const input = {
    orders: [],
    won: true,
    amount: 1000n,
    sales: 500n,
    netSales: 500n,
    cost: 100n,
    purchase: 50n,
    plannedCost: 170n,
    completed: false,
    exempt: false,
    labour: 90n,
    plannedLabour: 120n,
  };
  expect(profitNumbers(input)).toMatchObject({ cost: 190n, gross: 310n, forecastCost: 290n });
  const result = profitNumbers({
    ...input,
    cost: 200_000n,
    labour: 100_000n,
    plannedCost: 500_000n,
    plannedLabour: 300_000n,
  });
  expect(result.breakdown.expenses - result.actualExpenses).toBe(300_000n);
  expect(profitNumbers({ ...input, plannedCost: 80n, plannedLabour: 30n })).toMatchObject({
    forecastCost: 240n,
  });
  expect(profitNumbers({ ...input, completed: true })).toMatchObject({
    forecastCost: 190n,
    forecast: 310n,
  });
});

it("予算の未定を残し、見込みの内訳は合計と一致する", () => {
  const input = {
    orders: [{ amount: 100n, taxAmount: 10n }],
    won: true,
    amount: 120n,
    sales: 33n,
    netSales: 30n,
    cost: 80n,
    purchase: 25n,
    labour: 20n,
    plannedCost: 130n,
    plannedLabour: 40n,
    completed: false,
    exempt: true,
  };
  expect(profitNumbers(input).budget).toEqual({
    sales: 120n,
    expenses: 130n,
    labour: 40n,
    cost: 170n,
    gross: -50n,
  });
  expect(profitNumbers({ ...input, plannedCost: null }).budget).toMatchObject({
    cost: null,
    gross: null,
    labour: 40n,
  });
  expect(profitNumbers({ ...input, amount: null, plannedLabour: null }).budget).toMatchObject({
    cost: 130n,
    gross: null,
    labour: null,
  });
  expect(
    profitNumbers({ ...input, plannedCost: null, plannedLabour: null, amount: null }).budget,
  ).toEqual({ sales: null, expenses: null, labour: null, cost: null, gross: null });
  expect(profitNumbers({ ...input, orders: [] }).order).toBe(120n);
  for (const change of [
    {},
    { completed: true },
    { orders: [] },
    { exempt: false },
    { plannedCost: null, plannedLabour: null },
    { amount: null, orders: [] },
  ]) {
    const {
      forecastSales,
      forecastCost,
      forecast,
      breakdown: b,
    } = profitNumbers({ ...input, ...change });
    expect(forecastCost).toBe(b.expenses + b.labour);
    expect(forecastSales).toBe(b.outstanding === null ? null : b.sales + b.outstanding);
    expect(forecast).toBe(forecastSales === null ? null : forecastSales - forecastCost);
  }
});

it("5つの並びと件数は検索・担当を絞った後に決める", () => {
  const deal = (id: string, kind: string, assigneeId: string, completed = false) => ({
    id,
    title: id,
    stage: { kind, name: kind },
    assigneeId,
    customer: { id: "c", name: "架空商事" },
    dealItems: [],
    dealOrders: [],
    dealPlan: completed ? { completedOn: new Date("2027-01-01") } : null,
    amount: 100n,
  });
  const data = {
    targets: new Map(),
    deals: [
      deal("a", "won", "u"),
      deal("b", "hold", "u"),
      deal("c", "open", "v"),
      deal("d", "lost", "u"),
      deal("e", "won", "u", true),
      { ...deal("f", "open", "u"), customer: { id: "b", name: "別会社" } },
    ],
  } as unknown as Parameters<typeof calculateProfit>[0];
  for (const [show, ids] of Object.entries({
    active: ["a"],
    before: ["b", "c"],
    completed: ["e"],
    mine: ["a", "b"],
    all: ["a", "b", "c", "d", "e"],
  })) {
    const result = calculateProfit(data, { show, userId: "u", q: "架空" });
    expect(result.deals.map((d) => d.id)).toEqual(ids);
    expect(result.counts).toEqual({ active: 1, before: 2, completed: 1, mine: 2, all: 5 });
  }
  expect(calculateProfit(data, { show: "before", assigneeId: "v" }).counts).toEqual({
    active: 0,
    before: 1,
    completed: 0,
    mine: 0,
    all: 1,
  });
  expect(
    calculateProfit(data, { show: "mine", userId: "u", assigneeId: "v", q: "架空" }).deals.map(
      (d) => d.id,
    ),
  ).toEqual(["a", "b"]);
});
