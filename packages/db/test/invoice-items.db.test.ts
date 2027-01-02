// Requires features: invoicing
import { describe, expect, it } from "vitest";
import {
  exportInvoiceItemsCsv,
  importInvoiceItemsCsv,
  previewInvoiceItemsCsv,
  saveInvoiceItem,
  newId,
} from "../src";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";

const actor = "tester@example.com";
const values = {
  taxCategoryCode: "sales_10",
  unitPrice: "20",
  pricesIncludeTax: false,
  unit: "本",
  isActive: true,
};
const csv = (items: Parameters<typeof exportInvoiceItemsCsv>[0]) =>
  new TextEncoder().encode(exportInvoiceItemsCsv(items));

describe.skipIf(!hasTestDatabase)("品目", () => {
  it("品名とコードは使用中だけ一意で、同時登録と再開も競合する", async () => {
    const db = testPrisma();
    const code = newId();
    const input = { ...values, name: code + " Ａ", code };
    const results = await Promise.allSettled([
      saveInvoiceItem(db, input, actor),
      saveInvoiceItem(db, { ...input, name: code + " A", code: null }, actor),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const row = await db.invoiceItem.findFirstOrThrow({ where: { name: { startsWith: code } } });
    await expect(
      db.invoiceItem.create({ data: { ...input, id: newId(), name: code + " A ", code: null } }),
    ).rejects.toThrow();
    await saveInvoiceItem(db, { isActive: false }, actor, row.id);
    const other = await saveInvoiceItem(db, input, actor);
    await expect(saveInvoiceItem(db, { ...input, name: code + " B" }, actor)).rejects.toThrow(
      "コード",
    );
    await expect(saveInvoiceItem(db, { isActive: true }, actor, row.id)).rejects.toThrow("品名");
    await saveInvoiceItem(db, { isActive: false }, actor, other.id);
    await saveInvoiceItem(db, { isActive: true }, actor, row.id);
    expect(
      (await db.auditLog.findMany({ where: { entityId: row.id }, orderBy: { id: "asc" } })).map(
        (r) => r.action,
      ),
    ).toEqual(["invoice_item.create", "invoice_item.stop", "invoice_item.restore"]);
  });

  it("CSV の追加・変更・変更なしを確認し、エラーや確認後の変更で全件を止める", async () => {
    const db = testPrisma();
    const code = newId();
    const first = await saveInvoiceItem(db, { ...values, name: code, code }, actor);
    const second = await saveInvoiceItem(db, { ...values, name: code + "B" }, actor);
    const bytes = csv([
      { ...first, name: code + "C" },
      second,
      { ...values, name: code + "D", code: null },
    ]);
    const preview = await previewInvoiceItemsCsv(db, bytes);
    expect(preview).toMatchObject({ add: 1, update: 1, unchanged: 1, errors: [] });
    const bad = csv([
      first,
      { ...second, unitPrice: "0.001" },
      { ...values, name: code + "E", code: null },
    ]);
    const invalid = await previewInvoiceItemsCsv(db, bad);
    expect(invalid.errors).toMatchObject([{ row: 3 }]);
    await expect(importInvoiceItemsCsv(db, bad, invalid.token, actor)).rejects.toThrow();
    await saveInvoiceItem(db, { unit: "式" }, actor, first.id);
    await expect(importInvoiceItemsCsv(db, bytes, preview.token, actor)).rejects.toThrow();
    expect(await db.invoiceItem.count({ where: { name: { startsWith: code } } })).toBe(2);
    await importInvoiceItemsCsv(db, bytes, (await previewInvoiceItemsCsv(db, bytes)).token, actor);
    expect(await previewInvoiceItemsCsv(db, bytes)).toMatchObject({ unchanged: 3, errors: [] });
    expect(await db.auditLog.count({ where: { entityId: first.id } })).toBe(3);
    const coded = csv([{ ...second, code: code.slice(0, 20) + "-2" }]);
    expect(await previewInvoiceItemsCsv(db, coded)).toMatchObject({ update: 1, errors: [] });
  });
});
