import type * as Db from "@niho-finance/db";
import { beforeEach, describe, expect, it, vi } from "vitest";

/* 20-reader §10.5: a form opened while a document is being read is filled when the reading ends. */

const reading = vi.hoisted(() => ({ ended: false }));

vi.mock("@niho-finance/db", async (importOriginal) => ({
  ...(await importOriginal<typeof Db>()),
  getPrismaClient: () => ({}),
  loadCardReceiptDefaults: () => Promise.resolve(new Map()),
  loadReadingStates: (_db: unknown, ids: readonly string[]) =>
    Promise.resolve(new Map(ids.map((id) => [id, reading.ended ? "proposed" : "reading"]))),
  getDocumentDetail: (_db: unknown, id: string) =>
    Promise.resolve({ id, status: "inbox", kind: "receipt", mime: "image/jpeg", byteSize: 1 }),
  // The reading ends right after its values were looked for.
  buildReadingProposal: () => {
    reading.ended = true;
    return Promise.resolve(null);
  },
  expenseEvidenceDetails: () => ({ partner: { kind: "none" }, registrationNumberPresent: null }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/actor", () => ({ actor: vi.fn() }));
vi.mock("@/lib/authz", () => ({ authorizeAction: () => Promise.resolve(null) }));

const { loadExpenseEvidenceAction } = await import("@/app/(app)/expenses/actions");

describe("loadExpenseEvidenceAction", () => {
  beforeEach(() => {
    reading.ended = false;
  });

  it("still says it is being read when the reading ends while the values are loaded", async () => {
    const result = await loadExpenseEvidenceAction("01HZX0000000000000000000AA");
    expect(reading.ended).toBe(true);
    expect(result).toMatchObject({ ok: true, data: { amount: null, readingPending: true } });
  });
});
