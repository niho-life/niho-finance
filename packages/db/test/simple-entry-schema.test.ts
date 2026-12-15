import { describe, expect, it } from "vitest";
import { simpleEntrySchema } from "../src";

const fields = {
  entryDate: "2026-12-15",
  description: "架空の取引",
  amount: "1100",
  segmentId: "",
  partnerId: "",
  memoTagIds: [],
  dueDate: "",
  documentId: "",
  detailLines: [],
  counterpart: "",
};

describe("simpleEntrySchema counterpart requirements", () => {
  it.each([
    { type: "income", accountId: "revenue", taxCategoryCode: "sales_10", label: "入金先" },
    { type: "expense", accountId: "expense", taxCategoryCode: "purchase_10", label: "支払元" },
  ] as const)(
    "requires the $label for settled $type entries",
    ({ type, accountId, taxCategoryCode, label }) => {
      const result = simpleEntrySchema.safeParse({
        ...fields,
        type,
        accountId,
        taxCategoryCode,
        timing: "settled",
      });

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues).toContainEqual(
          expect.objectContaining({ path: ["counterpart"], message: `${label}を選んでください` }),
        );
      }
    },
  );

  it.each([
    { type: "income", accountId: "revenue", taxCategoryCode: "sales_10" },
    { type: "expense", accountId: "expense", taxCategoryCode: "purchase_10" },
  ] as const)(
    "accepts a blank counterpart for later $type entries",
    ({ type, accountId, taxCategoryCode }) => {
      const result = simpleEntrySchema.safeParse({
        ...fields,
        type,
        accountId,
        taxCategoryCode,
        timing: "later",
        dueDate: "2026-12-31",
        partnerId: "partner",
      });

      expect(result.success).toBe(true);
      if (result.success) expect(result.data).toMatchObject({ timing: "later", counterpart: null });
    },
  );
});
