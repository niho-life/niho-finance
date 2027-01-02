import { describe, expect, it, vi } from "vitest";
import { createNihoAppClient } from "./client";

const config = { apiOrigin: "https://api.example.test", audience: "fixture-audience" };

describe("NIHO app client", () => {
  it("tells 8% and 1% of 軽減 apart from 2027-04-01 by the tax of the record", async () => {
    const record = (id: string, occurredAt: string, taxAmountYen: number | null) => ({
      id,
      number: 1,
      status: "UPSERT",
      type: "OTHER_INCOME",
      occurredAt,
      categoryKey: "other_income",
      categoryName: "収入",
      amountYen: 1080,
      currency: "JPY",
      paymentMethod: "CASH",
      taxTreatment: "REDUCED",
      taxAmountYen,
      qualifiedInvoiceNumber: null,
      description: null,
      counterpartyName: null,
      evidence: [],
    });
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      Response.json({
        items: [
          record("before", "2027-03-31T14:59:00.000Z", null),
          record("reduced", "2027-03-31T15:00:00.000Z", 80),
          record("food", "2027-03-31T15:00:00.000Z", 10),
          record("unknown", "2027-03-31T15:00:00.000Z", null),
          {
            id: "billing",
            kind: "BILLING_SALE",
            number: 1,
            status: "UPSERT",
            currency: "JPY",
            occurredAt: "2027-04-10T03:00:00.000Z",
            categoryKey: "food",
            categoryName: "飲食",
            amountYen: 1010,
            paymentMethod: "CASH",
            tax: { treatment: "REDUCED", ratePercent: 1 },
            stripe: null,
          },
        ],
        nextCursor: null,
        checkpoint: "fixture-complete",
      }),
    );
    const client = createNihoAppClient(config, {
      fetch,
      idToken: () => Promise.resolve("fixture-token"),
    });
    const { records } = await client.readPage({ spotId: "fixture-spot", cursor: null });
    expect(records).toMatchObject(
      ["sales_8r", "sales_8r", "sales_1r", null, "sales_1r"].map((taxCategoryCode) => ({
        taxCategoryCode,
      })),
    );
  });

  it("consumes the producer page and preserves original metadata without retaining member fields", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      Response.json({
        items: [
          {
            id: "fictional-income",
            number: 2,
            recordedAt: "2072-06-01T04:00:00.000Z",
            status: "UPSERT",
            action: "CORRECT",
            type: "OTHER_INCOME",
            occurredAt: "2072-06-01T03:00:00.000Z",
            categoryKey: "other_income",
            categoryName: "収入",
            amountYen: 1100,
            currency: "JPY",
            paymentMethod: "CASH",
            taxTreatment: "STANDARD",
            taxAmountYen: 100,
            qualifiedInvoiceNumber: null,
            description: null,
            counterpartyName: "除去する名前",
            memberId: "fictional-member",
            evidence: [],
          },
          {
            id: "fictional-expense",
            number: 1,
            status: "UPSERT",
            type: "EXPENSE",
            occurredAt: "2072-06-01T03:00:00.000Z",
            categoryKey: "supplies",
            categoryName: "消耗品",
            amountYen: 550,
            currency: "JPY",
            paymentMethod: "PAYPAY",
            taxTreatment: "OUT_OF_SCOPE",
            taxAmountYen: 0,
            qualifiedInvoiceNumber: null,
            description: "備品の購入",
            counterpartyName: "架空商店",
            evidence: Array.from({ length: 21 }, (_, index) => ({
              id: `fictional-original-${index + 1}`,
              sha256: "a".repeat(64),
              receiptForm: "ELECTRONIC",
              documentType: "INVOICE",
              receivedOn: "2072-06-01",
              sizeBytes: 22,
              contentType: "application/pdf",
            })),
          },
          {
            id: "fictional-old",
            number: 8,
            recordedAt: "2072-06-01T04:01:00.000Z",
            status: "OUT_OF_SCOPE",
          },
          { id: "fictional-canceled", number: 7, status: "CANCELED" },
        ],
        nextCursor: "opaque-following",
        checkpoint: null,
      }),
    );
    const idToken = vi.fn<() => Promise<string>>().mockResolvedValue("fixture-bearer");
    const client = createNihoAppClient(config, { fetch, idToken });
    const result = await client.readPage({
      spotId: "fictional-spot",
      cursor: "opaque=previous&value",
    });
    expect(idToken).toHaveBeenCalledWith("fixture-audience");
    const [url, request] = fetch.mock.calls[0] ?? [];
    expect(url instanceof URL && url.pathname).toBe(
      "/api/internal/finance-accounting/spots/fictional-spot/changes",
    );
    expect(url instanceof URL && url.searchParams.get("cursor")).toBe("opaque=previous&value");
    expect(request).toMatchObject({
      headers: { authorization: "Bearer fixture-bearer" },
      redirect: "error",
    });
    expect(result.nextCursor).toBe("opaque-following");
    expect(result.records[0]).toMatchObject({
      recordId: "fictional-income",
      version: 2,
      kind: "movement",
      type: "income",
      method: "cash",
      counterparty: null,
      taxCategoryCode: "sales_10",
    });
    expect(result.records[0]).not.toHaveProperty("memberId");
    expect(result.records[1]).toMatchObject({
      type: "expense",
      method: "paypay",
      counterparty: "架空商店",
      taxCategoryCode: "purchase_out",
    });
    expect(result.records[1]).toHaveProperty(
      "evidence.20",
      expect.objectContaining({
        id: "fictional-original-21",
        kind: "invoice_in",
        receiptMethod: "electronic",
        byteSize: 22,
      }),
    );
    expect(result.records.slice(2)).toEqual([
      { recordId: "fictional-old", version: 8, kind: "cancelled" },
      { recordId: "fictional-canceled", version: 7, kind: "cancelled" },
    ]);
  });

  it("imports signed manual sales and refunds and preserves only reconciliation IDs for Stripe", async () => {
    const shared = {
      kind: "BILLING_SALE",
      number: 1,
      status: "UPSERT",
      occurredAt: "2072-06-01T03:00:00.000Z",
      categoryKey: "DROPIN",
      categoryName: "ドロップイン",
      currency: "JPY",
      tax: { treatment: "STANDARD", ratePercent: 10 },
      amountYen: 1100,
      paymentMethod: "CASH",
      stripe: null,
    };
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      Response.json({
        items: [
          { ...shared, id: "sale" },
          {
            ...shared,
            id: "refund",
            kind: "BILLING_REFUND",
            amountYen: -540,
            paymentMethod: "PAYPAY",
            tax: { treatment: "REDUCED", ratePercent: 8 },
          },
          { ...shared, id: "unknown-tax", tax: { treatment: "STANDARD", ratePercent: 8 } },
          {
            ...shared,
            id: "stripe-sale",
            amountYen: null,
            paymentMethod: "STRIPE",
            stripe: {
              chargeId: null,
              paymentIntentId: "pi_Test",
              refundId: null,
              invoiceId: "in_Test",
            },
          },
          {
            ...shared,
            id: "stripe-refund",
            kind: "BILLING_REFUND",
            amountYen: null,
            paymentMethod: "STRIPE",
            stripe: {
              chargeId: "ch_Test",
              paymentIntentId: "pi_Test",
              refundId: "re_Test",
              invoiceId: null,
            },
          },
          { id: "sale", kind: "BILLING_SALE", number: 2, status: "OUT_OF_SCOPE" },
        ],
        nextCursor: null,
        checkpoint: "fixture-complete",
      }),
    );
    const client = createNihoAppClient(config, {
      fetch,
      idToken: () => Promise.resolve("fixture-token"),
    });
    const { records } = await client.readPage({ spotId: "fixture-spot", cursor: null });
    expect(records).toMatchObject([
      {
        kind: "movement",
        type: "sale",
        method: "cash",
        amountYen: 1100,
        taxCategoryCode: "sales_10",
      },
      {
        kind: "movement",
        type: "refund",
        method: "paypay",
        amountYen: 540,
        taxCategoryCode: "sales_8r",
      },
      { kind: "movement", taxCategoryCode: null },
      {
        kind: "stripe",
        paymentIntentId: "pi_Test",
        invoiceId: "in_Test",
        taxCategoryCode: "sales_10",
      },
      { kind: "stripe", refundId: "re_Test" },
      { kind: "cancelled", recordId: "sale", version: 2 },
    ]);
    expect(records[3]).not.toHaveProperty("amountYen");
    expect(records[4]).not.toHaveProperty("amountYen");
  });

  it("reads usage months and confirmation from the booking and PayPay producer contract", async () => {
    const base = {
      kind: "BILLING_SALE",
      number: 1,
      status: "UPSERT",
      currency: "JPY",
      tax: null,
      stripe: null,
      occurredAt: "2072-07-10T00:00:00.000Z",
      categoryKey: null,
      categoryName: null,
    };
    const booking = { providerKind: "SPACEMARKET", usageMonth: "2072-06", status: "PROVISIONAL" };
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      Response.json({
        items: [
          {
            ...base,
            id: "booking-sale",
            amountYen: 8_000,
            paymentMethod: "OTHER",
            externalBooking: booking,
          },
          {
            ...base,
            id: "booking-reversal",
            kind: "BILLING_REFUND",
            correctsEntryId: "booking-sale",
            amountYen: -8_000,
            paymentMethod: "OTHER",
            externalBooking: booking,
          },
          {
            ...base,
            id: "booking-final",
            amountYen: 10_000,
            paymentMethod: "OTHER",
            externalBooking: { ...booking, status: "CONFIRMED" },
          },
          {
            ...base,
            id: "booking-custom",
            amountYen: 2_000,
            paymentMethod: "OTHER",
            externalBooking: { ...booking, providerKind: "CUSTOM" },
          },
          { ...base, id: "paypay-mail-fixture", amountYen: 500, paymentMethod: "PAYPAY" },
          { id: "paypay-mail-fixture", number: 2, kind: "BILLING_SALE", status: "CANCELED" },
        ],
        nextCursor: null,
        checkpoint: "fictional-checkpoint",
      }),
    );
    const client = createNihoAppClient(config, {
      fetch,
      idToken: () => Promise.resolve("fixture-token"),
    });
    const { records } = await client.readPage({ spotId: "fixture-spot", cursor: null });
    expect(records).toMatchObject([
      {
        type: "sale",
        booking: { provider: "spacemarket", usageMonth: "2072-06-01", status: "provisional" },
      },
      {
        type: "refund",
        amountYen: 8_000,
        correctsRecordId: "booking-sale",
        booking: { status: "provisional" },
      },
      { type: "sale", amountYen: 10_000, booking: { status: "final" } },
      { type: "sale", method: "other" },
      { type: "sale", method: "paypay", categoryKey: null, amountYen: 500 },
      { kind: "cancelled", recordId: "paypay-mail-fixture", version: 2 },
    ]);
    expect(records[3]).not.toHaveProperty("booking");
  });

  it("addresses the evidence by spot and original ID and enforces the size limit", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response("larger than expected"));
    const client = createNihoAppClient(config, {
      fetch,
      idToken: () => Promise.resolve("fictional-token"),
    });
    await expect(
      client.readEvidence({
        spotId: "fictional-spot",
        evidenceId: "fictional-original",
        byteSize: 8,
      }),
    ).rejects.toMatchObject({ reason: "evidence" });
    const [url] = fetch.mock.calls[0] ?? [];
    expect(url instanceof URL && url.pathname).toBe(
      "/api/internal/finance-accounting/spots/fictional-spot/evidence/fictional-original",
    );
    expect(url instanceof URL && url.search).toBe("");
  });

  it("does not request a token for an invalid API origin", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const idToken = vi.fn<() => Promise<string>>();
    const client = createNihoAppClient(
      { ...config, apiOrigin: "https://api.example.test/redirect" },
      { fetch, idToken },
    );
    await expect(client.readPage({ spotId: "fictional-spot", cursor: null })).rejects.toMatchObject(
      { reason: "config" },
    );
    expect(fetch).not.toHaveBeenCalled();
    expect(idToken).not.toHaveBeenCalled();
  });

  it("reports a stale cursor instead of silently rereading a changed scope", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response(null, { status: 400 }));
    const client = createNihoAppClient(config, {
      fetch,
      idToken: () => Promise.resolve("fictional-token"),
    });
    await expect(
      client.readPage({ spotId: "fictional-spot", cursor: "old-cursor" }),
    ).rejects.toMatchObject({ reason: "cursor" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
