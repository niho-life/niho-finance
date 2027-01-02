import { describe, expect, it } from "vitest";
import { STANDARD_TAX_RATE_RULES, type CalendarDate } from "@niho-finance/ledger";
import {
  buildSalesOutlook,
  type OutlookDeal,
  type OutlookRound,
  type SalesOutlookInput,
} from "../src";

const item = {
  id: "deal",
  label: "架空の案件",
  counterparty: "架空の顧客",
  date: null,
  href: "/customers/deals/deal",
};
const deal: OutlookDeal = {
  item,
  partnerId: "buyer",
  terms: null,
  due: "2027-04-30",
  expectedOn: null,
  outstanding: 1_000_000n,
  orders: [],
  recurringNet: 0n,
  advance: 0n,
  remainingCost: 0n,
  purchases: [],
};
const year = {
  id: "year",
  no: 1,
  startDate: "2027-04-01",
  endDate: "2028-03-31",
  lockedThrough: null,
  status: "open",
  accountingMethod: "tax_exclusive",
  consumptionTax: "general",
} as const;
function outlook(changes: Partial<OutlookDeal>, input: Partial<SalesOutlookInput> = {}) {
  return buildSalesOutlook({
    deals: [{ ...deal, ...changes }],
    prospects: [],
    rounds: [],
    today: "2027-04-01",
    from: "2027-04-01",
    through: "2028-03-31",
    fiscalYears: [year],
    taxRules: STANDARD_TAX_RATE_RULES,
    salesAccountId: "sales",
    costAccountId: "cost",
    ...input,
  });
}
const orders: OutlookDeal["orders"] = [
  {
    id: "a",
    amount: 500_000n,
    tax: 50_000n,
    due: "2027-04-10",
    unbilled: { net: 500_000n, tax: 50_000n },
  },
  { id: "b", amount: 500_000n, tax: 50_000n, due: "2027-06-30", unbilled: null },
];
function monthlyRounds(): OutlookRound[] {
  return Array.from({ length: 12 }, (_, i) => {
    const date =
      `${i < 9 ? 2027 : 2028}-${String(((i + 3) % 12) + 1).padStart(2, "0")}-10` as CalendarDate;
    return {
      item,
      allocations: [{ dealId: item.id, amount: 100_000n }],
      date,
      due: date,
      partnerId: "buyer",
      net: 100_000n,
      total: 110_000n,
      accountId: null,
      segmentId: null,
    };
  });
}

function checkCost(result: ReturnType<typeof outlook>, total: bigint, future = 0n) {
  const costs = result.movements.filter((m) => m.layer === "orderCost");
  const expenses = costs.reduce((sum, m) => sum - m.profit, 0n);
  expect(expenses + result.undated.cost + future).toBe(total);
  return costs;
}

describe("収支の見込み", () => {
  it("定期請求12回に受注残を使い切る", () => {
    const rounds = monthlyRounds();
    const { movements } = outlook(
      { outstanding: 1_200_000n, recurringNet: 1_200_000n },
      { rounds },
    );
    expect(movements.every((m) => m.layer === "recurring")).toBe(true);
    expect(movements.reduce((sum, m) => sum + m.profit, 0n)).toBe(1_200_000n);
  });
  it("請求済みの4月を除き、直接の売上は納期の早い順に引く", () => {
    const billed = { ...orders[0]!, unbilled: { net: 0n, tax: 0n } };
    expect(
      outlook({ orders: [billed, orders[1]!], outstanding: 500_000n }).movements,
    ).toMatchObject([{ profitMonth: "2027-06", profit: 500_000n }]);
    const moves = outlook({
      orders: [{ ...orders[1]!, unbilled: { net: 500_000n, tax: 50_000n } }, orders[0]!],
      outstanding: 800_000n,
    }).movements;
    expect(moves).toMatchObject([
      { profitMonth: "2027-04", profit: 300_000n },
      { profitMonth: "2027-06", profit: 500_000n },
    ]);
    expect(moves.reduce((sum, m) => sum + m.profit, 0n)).toBe(800_000n);
  });
  it("消費税の端数を最大剰余で配る", () => {
    const parts = orders.map((order) => ({
      ...order,
      unbilled: { net: 10n, tax: 1n },
    }));
    expect(outlook({ orders: parts, outstanding: 16n }).movements.map((m) => m.amount)).toEqual([
      6n,
      11n,
    ]);
  });
  it.each(["入金前", "入金後"])("前受金は資金だけから引く（%s）", () => {
    expect(
      outlook({ orders, advance: 330_000n }).movements.reduce((sum, m) => sum + m.amount, 0n),
    ).toBe(770_000n);
    expect(outlook({ advance: 330_000n }).movements).toMatchObject([
      { amount: 770_000n, profit: 1_000_000n },
    ]);
  });
  it("定期請求と残りの受注から前受金を一度だけ引く", () => {
    const round = {
      ...monthlyRounds()[0]!,
      allocations: [{ dealId: "deal", amount: 100_000n }],
    };
    const result = outlook({ recurringNet: 100_000n, advance: 330_000n }, { rounds: [round] });
    expect(result.movements.filter((move) => move.layer !== "orderCost")).toMatchObject([
      { layer: "recurring", amount: 0n, profit: 100_000n },
      { layer: "order", amount: 770_000n, profit: 900_000n },
    ]);
    const covered = outlook({ recurringNet: 1_000_000n, advance: 33_000n }, { rounds: [round] });
    expect(covered.movements).toMatchObject([{ layer: "recurring", amount: 77_000n }]);
  });
  it("人件費を除く原価30万円のうち発注残を期限に置く", () => {
    const { movements } = outlook({
      remainingCost: 800_000n - 300_000n - (300_000n - 100_000n),
      purchases: [{ amount: 120_000n, due: "2027-06-15", partnerId: "vendor" }],
    });
    expect(movements.filter((m) => m.layer === "orderCost")).toMatchObject([
      { profit: 0n, amount: -120_000n, cashMonth: "2027-06" },
      { profit: -300_000n, amount: -180_000n, cashMonth: "2027-05" },
    ]);
  });
  it("納期超過は今月、日付のない受注と期限切れ商談は未定", () => {
    const result = outlook(
      {
        orders: [
          { ...orders[0]!, due: "2027-03-03" },
          { ...orders[1]!, due: null },
        ],
        due: null,
      },
      {
        prospects: [
          { ...deal, amount: 123n, expectedOn: "2027-03-31" },
          { ...deal, amount: null, expectedOn: "2027-04-10" },
        ],
      },
    );
    expect(result.movements).toMatchObject([
      { profitMonth: "2027-04", item: { note: "overdue", date: "2027-03-03" } },
    ]);
    expect(result.undated).toEqual({ count: 1, amount: 500_000n, cost: 0n });
    expect(result.prospectsWithoutDate).toEqual({ count: 2, amount: 123n });
  });
  it("期の境界と最終期以降に計上月の方式を使う", () => {
    const fiscalYears: SalesOutlookInput["fiscalYears"] = [
      { ...year, endDate: "2027-04-30" },
      {
        ...year,
        startDate: "2027-05-01",
        endDate: "2027-05-31",
        accountingMethod: "tax_inclusive",
      },
      { ...year, startDate: "2027-06-01", endDate: "2027-06-30", consumptionTax: "exempt" },
    ];
    const prospects: SalesOutlookInput["prospects"] = (
      ["2027-04-30", "2027-05-01", "2027-06-01", "2027-07-01"] as const
    ).map((due) => ({ ...deal, expectedOn: "2027-04-01", due, amount: 100n }));
    const { movements } = outlook({}, { deals: [], prospects, fiscalYears });
    expect(movements.map((m) => m.profit)).toEqual([100n, 110n, 110n, 110n]);
    expect(movements.map((m) => m.amount)).toEqual([110n, 110n, 110n, 110n]);
  });
});

describe("受注残と原価の配分", () => {
  it("月途中の開始でも当月の原価を含め、発注の資金は税込にする", () => {
    const result = outlook(
      {
        due: "2027-05-20",
        remainingCost: 100_000n,
        purchases: [
          { amount: 100_000n, cashAmount: 110_000n, due: "2027-05-25", partnerId: "vendor" },
        ],
      },
      { today: "2027-05-12", from: "2027-05-12" },
    );
    expect(checkCost(result, 100_000n)).toMatchObject([
      { profitMonth: null, cashMonth: "2027-05", amount: -110_000n },
      { profitMonth: "2027-05", profit: -100_000n, amount: 0n },
    ]);
  });
  it.each([12, 24])("定期請求%d回の原価を12か月の範囲で計上する", (count) => {
    const rounds = monthlyRounds();
    const recurringNet = BigInt(count) * 100_000n;
    const result = outlook(
      { outstanding: recurringNet, recurringNet, remainingCost: 600_000n },
      { rounds },
    );
    const costs = checkCost(result, 600_000n, count === 24 ? 300_000n : 0n);
    const share = count === 24 ? -25_000n : -50_000n;
    expect(costs).toMatchObject(
      rounds.map((round, i) => ({
        profitMonth: round.date.slice(0, 7),
        profit: share,
        amount: share,
        cashMonth: rounds[i + 1]?.date.slice(0, 7) ?? null,
      })),
    );
  });
  it("損益を売上比で、発注は期限、残額は翌月に置く", () => {
    const result = outlook({
      orders: [
        { ...orders[0]!, amount: 300_000n, unbilled: { net: 300_000n, tax: 30_000n } },
        { ...orders[1]!, amount: 700_000n },
      ],
      remainingCost: 500_000n,
      purchases: [{ amount: 200_000n, due: "2027-05-31", partnerId: "vendor" }],
    });
    expect(checkCost(result, 500_000n)).toMatchObject([
      { profitMonth: null, profit: 0n, cashMonth: "2027-05", amount: -200_000n },
      { profitMonth: "2027-04", profit: -150_000n, cashMonth: "2027-05", amount: -90_000n },
      { profitMonth: "2027-06", profit: -350_000n, cashMonth: "2027-07", amount: -210_000n },
    ]);
  });
  it("日付未定と期間外を含む月別配分で端数を保つ", () => {
    const result = outlook({
      due: null,
      orders: [
        ...orders.map((order, i) => ({ ...order, due: i === 0 ? null : ("2028-04-01" as const) })),
        { ...orders[1]!, id: "c", due: "2027-06-30" },
      ],
      outstanding: 1_500_000n,
      remainingCost: 5n,
    });
    expect(result.undated).toEqual({ count: 1, amount: 500_000n, cost: 1n });
    expect(checkCost(result, 5n, 2n)).toMatchObject([{ profit: -2n, amount: -2n }]);
  });
  it("売上が0なら案件の日付を使い、期限のない発注も翌月に払う", () => {
    const result = outlook({
      outstanding: 0n,
      remainingCost: 10n,
      purchases: [{ amount: 10n, due: null, partnerId: null }],
    });
    expect(checkCost(result, 10n)).toMatchObject([
      { profitMonth: "2027-04", cashMonth: "2027-05", amount: -10n },
    ]);
    const unknown = outlook({ outstanding: 0n, due: null, remainingCost: 10n });
    expect(checkCost(unknown, 10n)).toEqual([]);
    expect(unknown.undated.cost).toBe(10n);
  });
  it("複数案件の定期請求は各案件の配分額を使う", () => {
    const round = {
      ...monthlyRounds()[0]!,
      allocations: [
        { dealId: "deal", amount: 30_000n },
        { dealId: "other", amount: 70_000n },
      ],
    };
    const result = outlook(
      {},
      {
        rounds: [round],
        deals: [
          {
            ...deal,
            recurringNet: 30_000n,
            outstanding: 100_000n,
            remainingCost: 100n,
            due: "2027-06-01",
          },
          {
            ...deal,
            item: { ...item, id: "other" },
            recurringNet: 70_000n,
            outstanding: 100_000n,
            remainingCost: 100n,
            due: "2027-07-01",
          },
        ],
      },
    );
    expect(checkCost(result, 200n).map((m) => m.profit)).toEqual([-30n, -70n, -70n, -30n]);
  });
  it("金額のない受注は日付があっても未定に数える", () => {
    const result = outlook({ outstanding: null });
    expect(result.undated).toEqual({ count: 1, amount: 0n, cost: 0n });
    expect(result.movements).toEqual([]);
  });
  it.each([
    ["2027-03-31", "2027-04"],
    ["2027-05-01", "2027-05"],
  ] as const)("前月の下書きの期限%sを今日より前に置かない", (due, cashMonth) => {
    const round = { ...monthlyRounds()[0]!, draft: true, date: "2027-03-05" as const, due };
    const result = outlook({ recurringNet: 100_000n, outstanding: 100_000n }, { rounds: [round] });
    expect(result.movements).toMatchObject([
      {
        layer: "recurring",
        profitMonth: "2027-04",
        cashMonth,
        profit: 100_000n,
        amount: 110_000n,
        item: { date: "2027-04-01" },
      },
    ]);
  });
  it("明細より多い受注残に受注全体の税率を使う", () => {
    const result = outlook({
      orders: [
        { ...orders[0]!, unbilled: { net: 100_000n, tax: 10_000n } },
        { ...orders[1]!, tax: 30_000n, unbilled: { net: 0n, tax: 0n } },
      ],
      outstanding: 300_000n,
    });
    expect(result.movements.map((m) => m.amount)).toEqual([110_000n, 216_000n]);
  });
  it("納期の過ぎた商談は受注予定日に置く", () => {
    const result = outlook(
      {},
      {
        deals: [],
        prospects: [{ ...deal, due: "2027-03-31", expectedOn: "2027-06-15", amount: 100_000n }],
      },
    );
    expect(result.movements).toMatchObject([
      { profitMonth: "2027-06", cashMonth: "2027-07", item: { date: "2027-06-15" } },
    ]);
  });
});
