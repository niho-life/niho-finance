import { describe, expect, it } from "vitest";
import { listExpenseItems, resolveExpenseItem, saveExpenseItem, submitExpenseClaim } from "../src";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";
import { createFiscalYear } from "./support/refs";

describe.skipIf(!hasTestDatabase)("expense items", () => {
  it("boots standard items, posts using the expense rules and blocks disabled mappings", async () => {
    const db = testPrisma();
    const actor = "owner@example.com";
    const claimant = await db.user.findUniqueOrThrow({ where: { email: actor } });
    const items = await listExpenseItems(db);
    expect(items.length).toBe(10);
    const transit = items.find((item) => item.transportDefault);
    if (!transit) throw new Error("default expense item is missing");
    const mapping = await resolveExpenseItem(db, transit.id);
    const segment = await db.segment.findUniqueOrThrow({ where: { code: "corporate" } });
    await createFiscalYear(db, {
      no: 300,
      startDate: "2160-04-01",
      endDate: "2161-03-31",
      tax: { consumptionTax: "general", accountingMethod: "tax_inclusive" },
    });
    const result = await submitExpenseClaim(
      db,
      {
        claimantId: claimant.id,
        spentOn: "2160-04-02",
        description: "架空の交通費",
        segmentId: segment.id,
        amount: "1100",
        ...mapping,
      },
      { actor },
    );
    expect(result.claim).toMatchObject({
      accountId: mapping.accountId,
      taxCategoryCode: mapping.taxCategoryCode,
      amount: 1100n,
    });
    const updated = await saveExpenseItem(db, { ...transit, isActive: false }, actor);
    try {
      expect(updated.transportDefault).toBe(false);
      await expect(resolveExpenseItem(db, transit.id)).rejects.toMatchObject({ field: "itemId" });
      expect(
        await db.auditLog.count({ where: { entityId: transit.id, action: "expense_item.update" } }),
      ).toBe(1);
      const another = items.find((item) => item.accountId !== transit.accountId);
      if (!another) throw new Error("second expense item is missing");
      await db.account.update({ where: { id: another.accountId }, data: { isActive: false } });
      try {
        await expect(resolveExpenseItem(db, another.id)).rejects.toThrow("設定 › 経費の種類");
      } finally {
        await db.account.update({ where: { id: another.accountId }, data: { isActive: true } });
      }
    } finally {
      await db.expenseItem.update({
        where: { id: transit.id },
        data: { isActive: transit.isActive, transportDefault: transit.transportDefault },
      });
    }
  });
});
