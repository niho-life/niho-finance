import { readFileSync } from "node:fs";
import { STANDARD_TAX_RATE_RULES, TAX_CATEGORIES } from "@niho-finance/ledger";
import { describe, expect, it } from "vitest";
import type { Prisma } from "../src/prisma";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";

const statements = readFileSync(
  new URL(
    "../prisma/migrations/20270101000000_553_food_tax_one_percent/migration.sql",
    import.meta.url,
  ),
  "utf8",
)
  .split(";")
  .filter((statement) => statement.trim() !== "");

const TABLES = ["tax_category", "tax_rate_rule", "audit_log", "card_receipt"];
const rollback = new Error("rollback migration");

/** Runs on empty copies of the tables, which the unqualified names of the migration find first. */
async function onCopies(run: (tx: Prisma.TransactionClient) => Promise<void>) {
  await expect(
    testPrisma().$transaction(async (tx) => {
      for (const table of TABLES) {
        await tx.$executeRawUnsafe(
          `CREATE TEMP TABLE "${table}" (LIKE public."${table}" INCLUDING ALL) ON COMMIT DROP`,
        );
      }
      await tx.$executeRawUnsafe(`ALTER TABLE "card_receipt"
        DROP CONSTRAINT "card_receipt_tax_rate_check",
        ADD CONSTRAINT "card_receipt_tax_rate_check" CHECK ("tax_rate" IN ('10', '8', 'none'))`);
      await run(tx);
      throw rollback;
    }),
  ).rejects.toBe(rollback);
}

const migrate = async (tx: Prisma.TransactionClient) => {
  for (const statement of statements) await tx.$executeRawUnsafe(statement);
};

const categoriesOf = (tx: Prisma.TransactionClient, schema = "") =>
  tx.$queryRawUnsafe(`SELECT code, name, direction::text, kind::text, sort_order AS "sortOrder",
    is_active AS "isActive" FROM ${schema}"tax_category" ORDER BY code COLLATE "C"`);
/** Without the rules that other files add on the settings screen's path. */
const rulesOf = (tx: Prisma.TransactionClient, schema = "") =>
  tx.$queryRawUnsafe(`SELECT tax_category_code AS "taxCategoryCode",
    effective_from::text AS "effectiveFrom", effective_to::text AS "effectiveTo",
    rate_percent AS "ratePercent", deductible_percent AS "deductiblePercent", enabled, note
    FROM ${schema}"tax_rate_rule" AS rule WHERE NOT EXISTS (SELECT 1 FROM ${schema}"audit_log"
      WHERE action = 'tax_rate_rule.create' AND entity_id = rule.id)
    ORDER BY tax_category_code COLLATE "C", effective_from`);

const byCode = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const expectedCategories = [...TAX_CATEGORIES]
  .sort((a, b) => byCode(a.code, b.code))
  .map((category) => ({ ...category, isActive: true }));
const expectedRules = [...STANDARD_TAX_RATE_RULES]
  .sort(
    (a, b) =>
      byCode(a.taxCategoryCode, b.taxCategoryCode) || byCode(a.effectiveFrom, b.effectiveFrom),
  )
  .map((rule) => ({ ...rule, note: rule.note ?? null }));

describe.skipIf(!hasTestDatabase)("飲食料品 1% の移行", () => {
  it("既存の会社の税区分と税率を、新しい会社と同じにする", async () => {
    await onCopies(async (tx) => {
      // The company before this migration: no 1% category, and the disabled 1% rows under 8%.
      const isFood = (code: string) => code.includes("_1r");
      for (const [index, category] of TAX_CATEGORIES.entries()) {
        if (isFood(category.code)) continue;
        await tx.$executeRawUnsafe(
          `INSERT INTO "tax_category" (id, code, name, direction, kind, sort_order)
           VALUES ($1, $2, $3, $4::"tax_direction", $5::"tax_kind", $6)`,
          `c${index}`,
          category.code,
          category.name,
          category.direction,
          category.kind,
          category.sortOrder,
        );
      }
      const old = [
        ["sales_8r", "2027-04-01", "2029-03-31", null],
        ["purchase_8r", "2027-04-01", "2029-03-31", 100],
        ["purchase_8r_ni", "2027-04-01", "2028-09-30", 70],
        ["purchase_8r_ni", "2028-10-01", "2029-03-31", 50],
      ] as const;
      const insertRule = (
        id: string,
        values: readonly [string, string, string | null, number | null],
        rate: number,
        enabled: boolean,
      ) =>
        tx.$executeRawUnsafe(
          `INSERT INTO "tax_rate_rule" (id, tax_category_code, effective_from, effective_to,
             deductible_percent, rate_percent, enabled)
           VALUES ($1, $2, $3::date, $4::date, $5, $6, $7)`,
          id,
          ...values,
          rate,
          enabled,
        );
      for (const [index, rule] of STANDARD_TAX_RATE_RULES.entries()) {
        if (isFood(rule.taxCategoryCode)) continue;
        await insertRule(
          `r${index}`,
          [rule.taxCategoryCode, rule.effectiveFrom, rule.effectiveTo, rule.deductiblePercent],
          rule.ratePercent,
          rule.enabled,
        );
      }
      for (const [index, values] of old.entries()) {
        await insertRule(`old${index}`, values, 1, index === 0);
      }

      await migrate(tx);
      expect(await categoriesOf(tx)).toEqual(expectedCategories);
      expect(await rulesOf(tx)).toEqual(expectedRules);
      expect(
        await tx.$queryRaw`SELECT "action", "entity_id" FROM "audit_log" ORDER BY "entity_id"`,
      ).toEqual(
        old.map((_, index) => ({ action: "tax_rate_rule.delete", entity_id: `old${index}` })),
      );
      expect(
        await tx.$queryRaw`SELECT pg_get_constraintdef(oid) LIKE '%''1''%' AS "allows"
          FROM pg_constraint WHERE conname = 'card_receipt_tax_rate_check'
           AND conrelid = '"card_receipt"'::regclass`,
      ).toEqual([{ allows: true }]);

      // A second run adds nothing.
      await migrate(tx);
      expect(await rulesOf(tx)).toEqual(expectedRules);

      // The seeded company of the tests was made by the bootstrap.
      expect(await categoriesOf(tx, "public.")).toEqual(expectedCategories);
      expect(await rulesOf(tx, "public.")).toEqual(expectedRules);
    });
  });

  it("標準データの無い会社には何も足さない", async () => {
    await onCopies(async (tx) => {
      await migrate(tx);
      expect(await categoriesOf(tx)).toEqual([]);
      expect(await rulesOf(tx)).toEqual([]);
    });
  });
});
