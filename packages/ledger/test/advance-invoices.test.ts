import { expect, it } from "vitest";
import {
  advanceBalance,
  advanceLimit,
  advanceStart,
  invoiceDueNow,
  invoiceReceiptAmount,
} from "../src";

it("counts gross deposits once and ignores every cancelled movement", () => {
  const deposit = { amount: 329560n, fee: 440n, cancelled: false };
  const application = { kind: "advance" as const, amount: 100000n, fee: 0n, cancelled: false };
  const refund = { kind: "refund" as const, amount: 30000n, fee: 0n, cancelled: false };
  const active = [deposit, application, refund];
  expect(
    advanceBalance([...active, ...active.map((item) => ({ ...item, cancelled: true }))]),
  ).toEqual({ received: 330000n, used: 130000n, remaining: 200000n });
  expect(invoiceReceiptAmount(330000n, [deposit, refund])).toBe(330000n);
  expect(invoiceReceiptAmount(1100000n, [application, { ...application, cancelled: true }])).toBe(
    1000000n,
  );
  expect(invoiceReceiptAmount(100000n, [application])).toBe(0n);
});
it("uses the smaller balance and the later date", () => {
  expect(advanceLimit(50n, 100n)).toBe(50n);
  expect(advanceLimit(100n, 50n)).toBe(50n);
  expect(advanceStart("2026-06-01", "2026-06-02")).toBe("2026-06-02");
  expect(advanceStart("2026-06-02", "2026-06-01")).toBe("2026-06-02");
  expect(invoiceDueNow(1100000n, [{ amount: 100000n }, { amount: 230000n }])).toBe(770000n);
});
