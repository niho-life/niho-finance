import { describe, expect, it, vi } from "vitest";
import {
  createPaymentLink,
  setPaymentLinkActive,
  INVOICE_METADATA_KEY,
  type PaymentLinkClient,
} from "../src/stripe/payment-link";
import { toBalanceTransaction } from "../src/stripe/client";
import { convertBalanceTransaction } from "../src/stripe/convert";

const metadataId = "e826f707-dae9-4bbc-be8d-83204529c149";
const input = { invoiceId: "invoice-1", metadataId, number: "INV-2027-0001", amount: 500n };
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
      { idempotencyKey: "invoice-card-invoice-1" },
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
      });
    expect(create).toHaveBeenCalledTimes(1);
    create.mockRejectedValueOnce(new Error(url));
    expect(await createPaymentLink("fake", input, sdk)).toEqual({ ok: false, failure: "rejected" });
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
