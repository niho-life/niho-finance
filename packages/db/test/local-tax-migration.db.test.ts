import { readFileSync } from "node:fs";
import { DEFAULT_LOCAL_TAX, estimateCorporateTax } from "@niho-finance/ledger";
import { describe, expect, it } from "vitest";
import { loadCorporateTaxEstimate, getCompany } from "../src";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";

describe.skipIf(!hasTestDatabase)("地方税の移行", () => {
  it("既存の会社の概算を維持する", async () => {
    const migration = readFileSync(
      new URL(
        "../prisma/migrations/20261230100000_486_company_tax_settings/migration.sql",
        import.meta.url,
      ),
      "utf8",
    );
    const update = migration.split(";")[1]!;
    const rollback = new Error("rollback migration");
    await expect(
      testPrisma().$transaction(async (tx) => {
        const year = await tx.fiscalYear.findFirstOrThrow({ orderBy: { no: "asc" } });
        const current = await loadCorporateTaxEstimate(tx, year.id);
        const previous = estimateCorporateTax({
          period: current.fiscalYear,
          pretaxIncome: current.pretaxIncome,
          lossCarryforward: current.lossCarryforward,
        });
        await tx.$executeRawUnsafe(update);
        expect((await getCompany(tx))?.localTax).toEqual(DEFAULT_LOCAL_TAX);
        expect((await loadCorporateTaxEstimate(tx, year.id)).estimate).toEqual(previous);
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });
});
