// Requires features: deal-profit
import { expect, it } from "vitest";
import { billingShares, billingTotals, unbilled } from "../src/customer-billing-math";

it("案件の顧客を優先し、残りを宛先に返す。合計と残高を別々に配分する", () => {
  const shares = [
    { dealId: "a", weight: 1n },
    { dealId: "b", weight: 1n },
    { dealId: null, weight: 1n },
  ];
  const owners = new Map([
    ["a", "店"],
    ["b", "支店"],
  ]);
  const parts = billingShares(101n, 49n, shares, owners, "本社");
  expect(parts.map((s) => s.customerId)).toEqual(["店", "支店", "本社"]);
  expect(parts.map((s) => s.total)).toEqual([34n, 34n, 33n]);
  expect(parts.map((s) => s.balance)).toEqual([17n, 16n, 16n]);
  expect(billingShares(101n, 49n, shares, owners, null)[2]?.customerId).toBeNull();
  expect(
    billingTotals(parts.map((part) => ({ ...part, status: "issued", queue: "overdue" }))),
  ).toEqual({ billed: 101n, unpaid: 49n, paid: 52n, overdue: 49n });
});

it("一部入金と振込手数料の充当を残高から引き算し、下書きと無効を除く", () => {
  expect(
    billingTotals([
      { status: "issued", queue: "receivable", total: 1100n, balance: 600n },
      { status: "sent", queue: "overdue", total: 550n, balance: 550n },
      { status: "paid", queue: "paid", total: 110n, balance: 0n },
      { status: "draft", queue: "draft", total: 100n, balance: 100n },
      { status: "void", queue: null, total: 100n, balance: 100n },
    ]),
  ).toEqual({ billed: 1760n, paid: 610n, unpaid: 1150n, overdue: 550n });
});

const input = {
  won: true,
  amount: 1000n,
  completed: false,
  exempt: false,
  standardRate: 10,
  orders: [],
  netSales: 250n,
};
it("明細の残りを税込で足し、明細のない受注の残額にだけ消費税を加える", () => {
  const orders = [
    { amount: 1800n, taxAmount: 180n, grossBalance: 440n },
    { amount: 1000n, taxAmount: 80n, grossBalance: null },
  ];
  expect(unbilled({ ...input, orders })).toBe(1250n);
  expect(unbilled({ ...input, orders, exempt: true })).toBe(1190n);
  expect(unbilled({ ...input, orders, netSales: 1100n })).toBe(440n);
  expect(unbilled({ ...input, orders, completed: true })).toBe(0n);
});
it("見込みだけなら未定、受注済みなら今日の税率を使う", () => {
  expect(unbilled({ ...input, won: false })).toBeNull();
  expect(unbilled({ ...input, amount: null })).toBeNull();
  expect(unbilled(input)).toBe(825n);
  expect(unbilled({ ...input, exempt: true })).toBe(750n);
  expect(unbilled({ ...input, netSales: 1200n })).toBe(0n);
});
