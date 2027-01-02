import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getInvoiceDetail, importDocumentCsv, previewDocumentCsv, type PrismaClient } from "../src";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";

const actor = "document-csv-test@example.com";
const fixture = readFileSync(
  new URL("../../../apps/web/test/fixtures/document-csv/three-documents.csv", import.meta.url),
);

describe.skipIf(!hasTestDatabase)("CSV document drafts", () => {
  let db: PrismaClient;
  beforeAll(() => {
    db = testPrisma();
  });
  afterAll(async () => {
    await db?.$disconnect();
  });

  it("previews the sum of three drafts, imports them in one operation and keeps the ledger unchanged", async () => {
    const preview = await previewDocumentCsv(db, "invoice", fixture);
    expect(preview.errors).toEqual([]);
    expect(preview.groups.map(({ total, lines }) => [total, lines])).toEqual([
      ["24200", 2],
      ["5400", 1],
      ["3000", 1],
    ]);
    const count = await db.journalEntry.count();
    const operationId = randomUUID();
    const meta = { operationId, filename: "見本.csv", token: preview.token };
    expect(await importDocumentCsv(db, "invoice", fixture, meta, { actor })).toEqual({ count: 3 });
    expect(await importDocumentCsv(db, "invoice", fixture, meta, { actor })).toEqual({ count: 3 });
    const drafts = await db.invoice.findMany({
      where: { title: { in: ["架空制作", "架空納品", "架空商品"] }, status: "draft" },
    });
    expect(drafts).toHaveLength(3);
    expect(drafts.find((row) => row.title === "架空納品")?.dueDate).not.toBeNull();
    expect(drafts.reduce((sum, row) => sum + row.total, 0n)).toBe(32600n);
    const issued = await getInvoiceDetail(db, drafts[0]!.id, { today: "2026-12-17" });
    expect(issued?.journalEntry).toBeNull();
    expect(await db.journalEntry.count()).toBe(count);
    expect(
      await db.auditLog.findFirst({
        where: { entityId: operationId, action: "document.csv.import" },
      }),
    ).toMatchObject({
      after: { filename: "見本.csv", count: 3 },
    });
  });

  it("reads 1% however the sheet names it, from its first day", async () => {
    const named = (label: string, date: string) =>
      Buffer.from(
        fixture
          .toString("utf8")
          .replace("8%（軽減）", label)
          .replace("架空納品,2026-12-16", `架空納品,${date}`),
      );
    for (const label of ["1%", "1%（軽減）", "1%(飲食料品)"]) {
      const preview = await previewDocumentCsv(db, "invoice", named(label, "2027-04-01"));
      expect(preview.errors).toEqual([]);
      expect(preview.groups[1]?.total).toBe("5050");
    }
    const early = await previewDocumentCsv(db, "invoice", named("1%", "2027-03-31"));
    expect(early.errors).toHaveLength(1);
  });

  it("reports the unknown partner's row without saving any draft", async () => {
    const data = Buffer.from(
      fixture.toString("utf8").replace("3,架空デザイン合同会社", "3,架空の未登録先"),
    );
    const preview = await previewDocumentCsv(db, "delivery", data);
    expect(preview.errors).toMatchObject([{ row: 5, missingPartner: true }]);
    const count = await db.invoice.count();
    await expect(
      importDocumentCsv(
        db,
        "delivery",
        data,
        { operationId: randomUUID(), filename: "見本.csv", token: preview.token },
        { actor },
      ),
    ).rejects.toThrow();
    expect(await db.invoice.count()).toBe(count);
  });
});
