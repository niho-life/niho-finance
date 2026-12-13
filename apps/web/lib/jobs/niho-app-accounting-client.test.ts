import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  createNihoAppAccountingClient,
  NihoAppAccountingError,
} from "./niho-app-accounting-client";

const origin = "https://accounting-source.example.test";
const audience = "https://accounting-audience.example.test";
const fixtureSpot = "fixture-spot-1";
const change = {
  kind: "BILLING_SALE",
  id: "fixture-ledger-1",
  number: 1,
  status: "UPSERT",
  recordedAt: "2026-12-13T04:00:00Z",
  occurredAt: "2026-12-13T03:00:00Z",
  correctsEntryId: null,
  categoryKey: "MERCHANDISE",
  categoryName: "商品売上",
  currency: "JPY",
  paymentMethod: "CASH",
  amountYen: 1800,
  tax: { treatment: "REDUCED", ratePercent: 8 },
  stripe: null,
} as const;

describe("NIHO app accounting client", () => {
  it("reads validated changes using the configured audience and a checkpoint", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        items: [{ ...change, buyer: "not part of the feed" }],
        nextCursor: null,
        checkpoint: "new checkpoint",
      }),
    );
    const token = vi.fn().mockResolvedValue("fixture-identity-token");
    const client = createNihoAppAccountingClient({ origin, audience, fetch: request, token });
    await expect(client.page(fixtureSpot, "previous checkpoint")).resolves.toEqual({
      items: [change],
      nextCursor: null,
      checkpoint: "new checkpoint",
    });
    expect(token).toHaveBeenCalledWith(audience);
    const [url, init] = request.mock.calls[0]!;
    expect((url as URL).searchParams.get("cursor")).toBe("previous checkpoint");
    expect(init).toMatchObject({
      headers: { authorization: "Bearer fixture-identity-token" },
      redirect: "error",
    });
  });

  it("rejects a Stripe amount and a reply with two cursor types", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          items: [
            {
              ...change,
              stripe: {
                chargeId: "ch_fixture",
                paymentIntentId: null,
                invoiceId: null,
                refundId: null,
              },
            },
          ],
          nextCursor: null,
          checkpoint: "checkpoint",
        }),
      )
      .mockResolvedValueOnce(
        Response.json({ items: [change], nextCursor: "next", checkpoint: "checkpoint" }),
      );
    const client = createNihoAppAccountingClient({
      origin,
      audience,
      fetch: request,
      token: () => Promise.resolve("fixture-token"),
    });
    await expect(client.page(fixtureSpot, null)).rejects.toBeInstanceOf(NihoAppAccountingError);
    await expect(client.page(fixtureSpot, null)).rejects.toBeInstanceOf(NihoAppAccountingError);
  });

  it("checks evidence bytes against the recorded SHA-256", async () => {
    const contents = new TextEncoder().encode("test evidence");
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(contents))
      .mockResolvedValueOnce(new Response(contents));
    const client = createNihoAppAccountingClient({
      origin,
      audience,
      fetch: request,
      token: () => Promise.resolve("fixture-token"),
    });
    const evidence = {
      id: "fixture-evidence",
      receiptForm: "ELECTRONIC",
      documentType: "RECEIPT",
      receivedOn: "2026-12-13",
      contentType: "application/pdf",
      sizeBytes: contents.byteLength,
      sha256: createHash("sha256").update(contents).digest("hex"),
    } as const;
    await expect(client.evidence(fixtureSpot, evidence)).resolves.toEqual(Buffer.from(contents));
    await expect(
      client.evidence(fixtureSpot, { ...evidence, sha256: "a".repeat(64) }),
    ).rejects.toBeInstanceOf(NihoAppAccountingError);
  });
});
