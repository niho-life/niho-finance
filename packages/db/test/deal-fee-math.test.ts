// Requires features: deal-profit
import { expect, it } from "vitest";
import {
  dealFeeAmount,
  dealFeeLineName,
  dealFeeState,
  parseDealFeeRate,
} from "../src/deal-fee-math";

it("料率を文字列から整数に直し、円未満を切り捨てる", () => {
  expect(["3", "3.25", "0.01", "100.00"].map(parseDealFeeRate)).toEqual([300, 325, 1, 10000]);
  for (const value of ["0", "100.01", "3.251", "1e1", "-1", ""])
    expect(parseDealFeeRate(value)).toBeNull();
  expect(dealFeeAmount(199n, 300)).toBe(5n);
  expect(dealFeeAmount(9007199254740993n, 10000)).toBe(9007199254740993n);
});

it("取消と無効を優先し、確認後は同じ差を出さない", () => {
  const row = {
    baseAmount: 1500000n,
    cancelledAt: null,
    billedAmount: 46800n,
    billedRateBp: 300,
    invoice: { status: "draft" },
  };
  expect(dealFeeState(row, 300)).toEqual({
    state: "draft",
    amount: 45000n,
    appliedRateBp: 300,
    reviewReason: "金額が変わりました（¥46,800 → ¥45,000）",
  });
  expect(dealFeeState({ ...row, invoice: { status: "paid" } }, 300).state).toBe("billed");
  for (const invoice of [null, { status: "void" }]) {
    expect(dealFeeState({ ...row, invoice }, 300)).toMatchObject({
      state: "unbilled",
      reviewReason: null,
    });
    expect(dealFeeState({ ...row, invoice, cancelledAt: new Date() }, 300)).toMatchObject({
      state: "cancelled",
      reviewReason: null,
    });
  }
  const cancelled = { ...row, cancelledAt: new Date() };
  expect(dealFeeState(cancelled, 300)).toEqual({
    state: "cancelled",
    amount: 0n,
    appliedRateBp: 300,
    reviewReason: "成果が取り消されました",
  });
  expect(dealFeeState({ ...cancelled, billedAmount: 0n }, 300).reviewReason).toBeNull();
});

it("発行した後に料率を変えても、請求した額のままにする", () => {
  const row = {
    baseAmount: 1560000n,
    cancelledAt: null,
    billedAmount: 46800n,
    billedRateBp: 300,
    invoice: { status: "sent" },
  };
  expect(dealFeeState(row, 200)).toMatchObject({ amount: 46800n, reviewReason: null });
  expect(dealFeeState({ ...row, baseAmount: 1000000n }, 200)).toMatchObject({
    amount: 30000n,
    reviewReason: "金額が変わりました（¥46,800 → ¥30,000）",
  });
  expect(dealFeeState({ ...row, invoice: { status: "draft" } }, 200).amount).toBe(31200n);
  const cancelled = { ...row, cancelledAt: new Date() };
  expect(dealFeeState(cancelled, 200)).toMatchObject({ amount: 0n, appliedRateBp: 300 });
  expect(dealFeeState({ ...cancelled, invoice: { status: "void" } }, 200).appliedRateBp).toBe(200);
});

it("品名の上限を超える場合は計算の根拠の名前だけを省く", () => {
  const fee = { itemName: "成果報酬", baseName: "手数料", rateBp: 300 };
  const result = { label: "購入 No.1024", baseAmount: 1560000n };
  expect(dealFeeLineName(fee, result)).toBe("成果報酬 購入 No.1024（手数料 1,560,000円 × 3%）");
  expect(dealFeeLineName({ ...fee, rateBp: 325, baseName: "名".repeat(200) }, result)).toBe(
    "成果報酬 購入 No.1024（1,560,000円 × 3.25%）",
  );
});
