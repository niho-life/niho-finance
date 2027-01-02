import type * as Db from "@niho-finance/db";
import { beforeEach, expect, it, vi } from "vitest";
import { reconcileDepositAction } from "@/app/(app)/invoices/deposit-actions";
import { revalidatePath } from "next/cache";
import {
  recordInvoicePaymentAction,
  sendInvoiceMailAction,
  voidInvoiceAction,
} from "@/app/(app)/invoices/actions";

const calls = vi.hoisted(() => ({
  check: vi.fn(),
  detail: vi.fn(),
  pay: vi.fn(),
  allocate: vi.fn(),
  cancel: vi.fn(),
  send: vi.fn(),
}));

vi.mock("@niho-finance/db", async (original) => ({
  ...(await original<typeof Db>()),
  getPrismaClient: () => ({}),
  checkInvoiceCardPayment: calls.check,
  getInvoiceDetail: calls.detail,
  recordInvoicePayment: calls.pay,
  reconcileIncomingDeposit: calls.allocate,
  voidInvoice: calls.cancel,
}));
vi.mock("@/app/(app)/invoices/_lib/mail", () => ({ sendInvoiceMail: calls.send }));
vi.mock("@/app/(app)/invoices/_lib/evidence", () => ({}));
vi.mock("@/lib/document-deals", () => ({}));
vi.mock("@/lib/invoice-seal", () => ({}));
vi.mock("@/lib/books-guard", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/actor", () => ({ ActorError: Error, actor: () => "tester@example.com" }));
vi.mock("@/lib/authz", () => ({ authorizeAction: () => null }));

const id = "invoice-1";
const detail = { status: "sent", sentAt: new Date(), overdue: true, balance: 500n };
const pay = (walletTransactionId = "") =>
  recordInvoicePaymentAction(id, {
    walletTransactionId,
    paidOn: "2027-01-01",
    amount: "500",
    walletId: "bank",
  });
const allocate = () =>
  reconcileDepositAction("line-1", {
    expectedRemaining: "1000",
    fee: "0",
    allocations: ["invoice-1", "invoice-2"].map((id) => ({
      id,
      kind: "invoice",
      expectedBalance: "500",
      applied: "500",
    })),
  });
const cancel = () => voidInvoiceAction(id, { reason: "訂正" });
const mail = () =>
  sendInvoiceMailAction(id, {
    key: "00000000-0000-4000-8000-000000000001",
    pdfDocumentId: null,
    attachmentIds: [],
    sentAt: detail.sentAt.toISOString(),
    to: "billing@example.com",
    subject: "請求書",
    text: "お支払いのご確認",
  });

beforeEach(() => {
  vi.clearAllMocks();
  calls.detail.mockResolvedValue(detail);
  calls.pay.mockResolvedValue({ id, balance: 0n, status: "paid" });
  calls.allocate.mockResolvedValue({ groupId: "group", remembered: null });
  calls.cancel.mockResolvedValue({ id, balance: 500n, status: "void" });
  calls.send.mockResolvedValue({ recorded: true });
});

it.each([
  ["recorded", "カードで支払われています。入金を記録しました"],
  ["review", "カードで支払われています。要対応で確認してください"],
])("stops the three actions and refreshes on %s", async (state, error) => {
  calls.check.mockResolvedValue(state);
  for (const run of [pay, cancel, mail]) {
    expect(await run()).toMatchObject({ ok: false, error, refresh: true });
  }
  expect(await allocate()).toMatchObject({ ok: false, error, refresh: true });
  expect(calls.allocate).not.toHaveBeenCalled();
  expect(revalidatePath).toHaveBeenCalledTimes(4);
  expect(calls.pay).not.toHaveBeenCalled();
  expect(calls.cancel).not.toHaveBeenCalled();
  expect(calls.send).not.toHaveBeenCalled();
});

it("continues with a notice when the check is unavailable", async () => {
  calls.check.mockResolvedValue("unknown");
  for (const run of [pay, cancel, mail]) {
    expect(await run()).toMatchObject({ ok: true, notice: "カードの入金は確かめられませんでした" });
  }
  expect(await allocate()).toMatchObject({
    ok: true,
    notice: "カードの入金は確かめられませんでした",
  });
  expect(calls.check).toHaveBeenLastCalledWith(
    {},
    ["invoice-1", "invoice-2"],
    expect.objectContaining({ walletTransactionId: "line-1" }),
  );
  expect(calls.allocate).toHaveBeenCalledOnce();
  expect(calls.pay).toHaveBeenCalledOnce();
  expect(calls.cancel).toHaveBeenCalledOnce();
  expect(calls.send).toHaveBeenCalledOnce();
});

it("checks the selected statement and skips the check on ordinary mail", async () => {
  calls.check.mockResolvedValue("unpaid");
  expect(await pay("line-1")).toMatchObject({ ok: true });
  expect(calls.check).toHaveBeenCalledWith(
    {},
    id,
    expect.objectContaining({ walletTransactionId: "line-1" }),
  );
  calls.detail.mockResolvedValue({ ...detail, sentAt: null });
  expect(await mail()).toMatchObject({ ok: true });
  expect(calls.check).toHaveBeenCalledOnce();
});
