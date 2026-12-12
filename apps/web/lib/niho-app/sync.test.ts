import { createHash } from "node:crypto";
import type * as Repo from "@niho-finance/db";
import type * as Storage from "../storage/save";
import { findDocumentBySha256, nihoAppRevisionSchema, type Db } from "@niho-finance/db";
import { expect, it, vi } from "vitest";
import { nihoAppOptions } from "./sync";

vi.mock("@niho-finance/db", async (importOriginal) => ({
  ...(await importOriginal<typeof Repo>()),
  findDocumentBySha256: vi.fn(),
  runInTransaction: vi.fn(),
}));
vi.mock("../storage/save", async (importOriginal) => ({
  ...(await importOriginal<typeof Storage>()),
  saveBytesAsDocument: vi.fn(),
}));

it("rejects the wrong evidence bytes before storing a document", async () => {
  vi.mocked(findDocumentBySha256).mockResolvedValue(null);
  const movement = nihoAppRevisionSchema.parse({
    kind: "movement",
    type: "expense",
    method: "cash",
    recordId: "fixture_expense",
    version: 1,
    cursor: { changedAt: "2072-06-01T04:00:00.000Z", changeId: "fixture_change" },
    occurredAt: "2072-06-01T03:00:00.000Z",
    amountYen: 500,
  });
  if (movement.kind !== "movement") throw new Error("expected an expense fixture");
  const options = nihoAppOptions({} as Db, "fixture-user", {
    readPage: vi.fn(),
    readEvidence: vi.fn().mockResolvedValue(Buffer.from("incorrect")),
  });

  await expect(
    options.saveEvidence({
      spotId: "fixture_spot",
      movement,
      evidence: {
        id: "fixture_evidence",
        sha256: createHash("sha256").update("different").digest("hex"),
        byteSize: 9,
        mime: "application/pdf",
        kind: "receipt",
        receivedOn: null,
        receiptMethod: null,
      },
    }),
  ).rejects.toMatchObject({ reason: "evidence" });
});
