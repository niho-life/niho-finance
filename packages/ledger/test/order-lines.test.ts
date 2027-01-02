import { it, expect } from "vitest";
import {
  orderProgress,
  orderQuantities,
  orderPercentage,
  type OrderDocument,
  type OrderLine,
} from "../src";
const line: OrderLine = {
  id: "a",
  kind: "amount",
  name: "試作",
  unit: "個",
  quantity: "10",
  unitPrice: "100",
  taxCategoryCode: "sales_10",
  amount: "1000",
};
function doc(
  docType: string,
  status: string,
  quantity: string,
  date = "2027-01-01",
): OrderDocument {
  return {
    docType,
    status,
    lines: [{ orderLineId: "a", quantity }],
    issueDate: new Date(date),
    deliveryDate: null,
  };
}
it("下書きと合算を予約し、無効を除く", () => {
  const progress = orderProgress(
    [line],
    [
      doc("delivery", "issued", "4"),
      doc("delivery", "draft", "6"),
      doc("invoice", "sent", "2"),
      doc("invoice", "draft", "1"),
      doc("invoice", "void", "8"),
    ],
  );
  expect(progress.rows[0]).toMatchObject({
    deliveryRemaining: 0n,
    billingRemaining: 700n,
    delivered: 400n,
    billed: 200n,
    pending: 100n,
  });
  expect(progress.deliveryStatus).toBe("一部納品");
  expect(progress.billingStatus).toBe("一部請求");
  expect(orderQuantities(progress, "invoice")[0]?.quantity).toBe("1");
});
it("納品書なしで請求済みなら納品済み、納品書の残りは別に数える", () => {
  const progress = orderProgress([line], [doc("invoice", "issued", "10")]);
  expect(progress).toMatchObject({
    deliveryStatus: "納品済み",
    billingStatus: "請求済み",
    revenueDate: null,
  });
  expect(orderQuantities(progress, "delivery")[0]?.quantity).toBe("10");
  expect(orderProgress([], []).billingStatus).toBe("—");
  expect(orderProgress([line], [])).toMatchObject({
    billingStatus: "未請求",
    deliveryStatus: "未納品",
  });
});
it("未請求の発行済み納品書の最新日を取る", () => {
  const progress = orderProgress(
    [line],
    [
      doc("delivery", "issued", "2"),
      { ...doc("delivery", "sent", "2"), deliveryDate: new Date("2027-01-04") },
      doc("delivery", "draft", "1", "2027-01-06"),
    ],
  );
  expect(progress.revenueDate).toEqual(new Date("2027-01-04"));
});
it("割合を切り捨てて残りまでにする", () => {
  const row = { id: "a", quantity: "1", ordered: "1.23", remaining: "0.8" };
  expect(orderPercentage(row, "50")).toBe("0.61");
  expect(orderPercentage(row, "100")).toBe("0.8");
  expect(orderPercentage(row, "1.1")).toBeNull();
  expect(orderPercentage({ ...row, ordered: "0.01" }, "1")).toBe("0");
});
