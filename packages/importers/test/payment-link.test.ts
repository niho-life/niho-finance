import Stripe from "stripe";
import { describe, expect, it, vi } from "vitest";
import {
  createPaymentLink,
  setPaymentLinkActive,
  INVOICE_METADATA_KEY,
  type PaymentLinkClient,
} from "../src/stripe/payment-link";
import { createStripeBalanceTransactionSource, toBalanceTransaction } from "../src/stripe/client";
import { convertBalanceTransaction } from "../src/stripe/convert";

const metadataId = "e826f707-dae9-4bbc-be8d-83204529c149";

describe("Stripe balance transaction sources", () => {
  const charge = "ch_test_pf_02";
  const refund = "re_test_pf_01";
  const dispute = "dp_test_km_01";
  const transaction = (source: unknown, reporting_category = "refund") =>
    ({ id: "txn_test_pf_01", source, reporting_category }) as Stripe.BalanceTransaction;

  it("keeps only the charge and dispute fields", () => {
    const privateFields = { reason: "discard", evidence: { name: "discard" }, card: "discard" };
    expect(
      toBalanceTransaction(
        transaction({
          object: "refund",
          id: refund,
          charge: { id: charge, ...privateFields },
          ...privateFields,
        }),
      ),
    ).toEqual({ ...transaction(refund), chargeId: charge });
    expect(
      toBalanceTransaction(
        transaction(
          {
            object: "dispute",
            id: dispute,
            charge,
            status: "needs_response",
            evidence_details: { due_by: 123, ...privateFields },
            ...privateFields,
          },
          "dispute",
        ),
      ),
    ).toEqual({
      ...transaction(dispute, "dispute"),
      chargeId: charge,
      disputeId: dispute,
      disputeStatus: "needs_response",
      disputeDueBy: 123,
    });
  });

  it("handles IDs alone and retries without expansion after a permission error", async () => {
    const page = { data: [transaction(refund), transaction(dispute, "dispute")], has_more: false };
    const list = vi
      .spyOn(Stripe.resources.BalanceTransactions.prototype, "list")
      .mockRejectedValueOnce(
        new Stripe.errors.StripePermissionError({ type: "invalid_request_error" }),
      )
      .mockResolvedValue(page as Awaited<ReturnType<Stripe["balanceTransactions"]["list"]>>);
    const retrieve = vi
      .spyOn(Stripe.resources.Refunds.prototype, "retrieve")
      .mockResolvedValue({ object: "refund", id: refund, charge } as Awaited<
        ReturnType<Stripe["refunds"]["retrieve"]>
      >);
    try {
      const source = createStripeBalanceTransactionSource({
        apiKey: "fake-read",
        requireChargeMetadata: true,
      });
      const result = await source.list({ limit: 10 });
      expect(result.data).toEqual([
        { ...transaction(refund), chargeId: charge },
        { ...transaction(dispute, "dispute"), disputeId: dispute },
      ]);
      expect(retrieve.mock.calls).toEqual([[refund]]);
      expect(list).toHaveBeenLastCalledWith({ limit: 10 });
    } finally {
      list.mockRestore();
      retrieve.mockRestore();
    }
  });
});
const input = {
  invoiceId: "invoice-1",
  attempt: 0,
  metadataId,
  number: "INV-2027-0001",
  amount: 500n,
};
const url = "https://pay.example.com/test";

describe("invoice card payment", () => {
  it("sends one restricted item and only the invoice reference", async () => {
    const create = vi.fn().mockResolvedValue({ id: "link", url, active: true, extra: "discard" });
    const update = vi.fn().mockResolvedValue({ active: false });
    const sdk = { create, update } as unknown as PaymentLinkClient;
    expect(await createPaymentLink("fake", input, sdk)).toEqual({
      ok: true,
      value: { id: "link", url, active: true },
    });
    expect(create).toHaveBeenCalledWith(
      {
        line_items: [
          {
            quantity: 1,
            price_data: {
              currency: "jpy",
              unit_amount: 500,
              product_data: { name: "請求書 INV-2027-0001" },
            },
          },
        ],
        payment_method_types: ["card"],
        restrictions: { completed_sessions: { limit: 1 } },
        payment_intent_data: { metadata: { [INVOICE_METADATA_KEY]: metadataId } },
        inactive_message: "この請求書のお支払いは受け付けていません",
      },
      { idempotencyKey: "invoice-card-invoice-1-0" },
    );
    expect(await setPaymentLinkActive("fake", "link", false, sdk)).toEqual({
      ok: true,
      value: false,
    });
    expect(update).toHaveBeenCalledWith("link", { active: false });
    for (const amount of [49n, 100000000n, 2n ** 64n])
      expect(await createPaymentLink("fake", { ...input, amount }, sdk)).toEqual({
        ok: false,
        failure: "rejected",
        responded: false,
      });
    expect(create).toHaveBeenCalledTimes(1);
    create.mockRejectedValueOnce(new Error(url));
    expect(await createPaymentLink("fake", input, sdk)).toEqual({
      ok: false,
      failure: "rejected",
      responded: false,
    });
  });
  it.each([
    [new Stripe.errors.StripeAPIError({ message: "fake", statusCode: 500 }), true],
    [new Stripe.errors.StripeConnectionError({ message: "fake" }), false],
  ] as const)("rotates the key only after an HTTP response (%s)", async (error, responded) => {
    const create = vi
      .fn()
      .mockRejectedValueOnce(error)
      .mockResolvedValueOnce({ id: "link", url, active: true });
    const sdk = { create, update: vi.fn() } as unknown as PaymentLinkClient;
    const result = await createPaymentLink("fake", input, sdk);
    expect(result).toEqual({ ok: false, failure: "network", responded });
    if (result.ok) throw new Error("Expected failure");
    await createPaymentLink("fake", { ...input, attempt: Number(result.responded) }, sdk);
    expect(create).toHaveBeenNthCalledWith(1, expect.any(Object), {
      idempotencyKey: "invoice-card-invoice-1-0",
    });
    expect(create).toHaveBeenNthCalledWith(2, expect.any(Object), {
      idempotencyKey: `invoice-card-invoice-1-${Number(responded)}`,
    });
  });
  it("retains only a UUID on the gross row", () => {
    const read = (id: string) =>
      toBalanceTransaction({
        id: "txn",
        amount: 500,
        fee: 10,
        created: 1,
        available_on: 1,
        fee_details: [],
        currency: "jpy",
        reporting_category: "charge",
        source: {
          object: "charge",
          id: "charge",
          metadata: { [INVOICE_METADATA_KEY]: id, private: "discard" },
        },
      } as unknown as Parameters<typeof toBalanceTransaction>[0]);
    const { rows } = convertBalanceTransaction(read(metadataId));
    expect(rows[0]?.raw).toMatchObject({ nihoFinanceInvoiceId: metadataId, source: "charge" });
    expect(JSON.stringify(rows[0]?.raw)).not.toContain("discard");
    expect(rows[1]?.raw).not.toHaveProperty("nihoFinanceInvoiceId");
    expect(read("bad")).not.toHaveProperty("nihoFinanceInvoiceId");
  });
});
