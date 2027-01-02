import { expect } from "vitest";
import {
  createJournalExport,
  downloadJournalExport,
  loadJournalExports,
  type PrismaClient,
} from "../../src";
import { owner } from "./feature-database";

export async function exportPending(db: PrismaClient, expected: string) {
  const pending = await loadJournalExports(db, owner);
  expect(pending.total).toBeGreaterThan(0);
  const exported = await createJournalExport(db, "freee", owner);
  expect(exported.count).toBe(pending.total);
  const csv = await downloadJournalExport(db, exported.id, owner);
  expect(csv?.fileName).toMatch(/\.csv$/u);
  expect(Buffer.from(csv!.content).toString()).toContain(expected);
  expect((await loadJournalExports(db, owner)).total).toBe(0);
}
