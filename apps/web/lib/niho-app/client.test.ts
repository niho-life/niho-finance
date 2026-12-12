import { describe, expect, it, vi } from "vitest";
import { createNihoAppClient } from "./client";

const config = {
  feedUrl: "https://finance-fixture.invalid/records",
  evidenceUrl: "https://finance-fixture.invalid/evidence",
  audience: "fixture-api",
};

describe("NIHO app feed client", () => {
  it("uses the configured audience and a stable cursor, and strips extraneous response fields", async () => {
    const fakeFetch = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        records: [
          {
            kind: "movement",
            type: "sale",
            method: "cash",
            recordId: "fixture_sale",
            version: 1,
            cursor: { changedAt: "2072-06-01T04:00:00.000Z", changeId: "change_2" },
            occurredAt: "2072-06-01T03:00:00.000Z",
            amountYen: 1100,
            counterparty: "架空の購入者",
            unrecognizedField: "fixture-private",
          },
        ],
        hasMore: false,
      }),
    );
    const idToken = vi.fn<() => Promise<string>>().mockResolvedValue("fixture-id-token");
    const client = createNihoAppClient(config, { fetch: fakeFetch, idToken });
    const result = await client.readPage({
      spotId: "fixture_spot",
      changedSince: "2072-05-25T00:00:00.000Z",
      after: { changedAt: "2072-06-01T04:00:00.000Z", changeId: "change_1" },
    });
    expect(idToken).toHaveBeenCalledWith("fixture-api");
    const [url, request] = fakeFetch.mock.calls[0]!;
    expect(url instanceof URL ? url.searchParams.get("afterChangeId") : null).toBe("change_1");
    expect(request).toMatchObject({
      redirect: "error",
      headers: { authorization: "Bearer fixture-id-token" },
    });
    expect(result.records[0]).toMatchObject({ counterparty: null, amountYen: 1100 });
    expect(result.records[0]).not.toHaveProperty("unrecognizedField");
  });

  it("does not send credentials to an evidence URL on another origin", async () => {
    const fakeFetch = vi.fn<typeof fetch>();
    const idToken = vi.fn<() => Promise<string>>().mockResolvedValue("fixture-id-token");
    const client = createNihoAppClient(
      { ...config, evidenceUrl: "https://other-fixture.invalid/file" },
      {
        fetch: fakeFetch,
        idToken,
      },
    );
    await expect(
      client.readEvidence({
        spotId: "fixture_spot",
        recordId: "fixture_record",
        version: 1,
        evidenceId: "fixture_document",
        byteSize: 32,
      }),
    ).rejects.toMatchObject({ reason: "config" });
    expect(fakeFetch).not.toHaveBeenCalled();
    expect(idToken).not.toHaveBeenCalled();
  });

  it("rejects an evidence body larger than the declared byte count", async () => {
    const client = createNihoAppClient(config, {
      fetch: vi.fn<typeof fetch>().mockResolvedValue(new Response("large")),
      idToken: () => Promise.resolve("fixture-id-token"),
    });
    await expect(
      client.readEvidence({
        spotId: "fixture_spot",
        recordId: "fixture_record",
        version: 1,
        evidenceId: "fixture_document",
        byteSize: 3,
      }),
    ).rejects.toMatchObject({ reason: "evidence" });
  });
});
