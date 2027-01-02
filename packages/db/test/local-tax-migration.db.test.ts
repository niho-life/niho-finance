import { readFileSync } from "node:fs";
import { DEFAULT_LOCAL_TAX, estimateCorporateTax, STANDARD_LOCAL_TAX } from "@niho-finance/ledger";
import { describe, expect, it } from "vitest";
import { getCompany, loadCorporateTaxEstimate } from "../src";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";

describe.skipIf(!hasTestDatabase)("地方税の移行", () => {
  it("既存の会社の概算を維持する", async () => {
    const migration = readFileSync(
      new URL(
        "../prisma/migrations/20261230130000_486_company_tax_settings/migration.sql",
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
        for (const address of [null, "東京都架空区見本町 1-2-3"]) {
          await tx.company.updateMany({ data: { address } });
          await tx.$executeRawUnsafe(update);
          expect((await getCompany(tx))?.localTax).toEqual(STANDARD_LOCAL_TAX);
          const { estimate } = await loadCorporateTaxEstimate(tx, year.id);
          expect(estimate.total).toBe(previous.total);
          expect(estimate.lines.map((line) => line.amount)).toEqual(
            previous.lines.map((line) => line.amount),
          );
        }
        await tx.company.updateMany({ data: { address: "神奈川県鎌倉市架空町 1-2-3" } });
        await tx.$executeRawUnsafe(update);
        expect((await getCompany(tx))?.localTax).toEqual(DEFAULT_LOCAL_TAX);
        expect((await loadCorporateTaxEstimate(tx, year.id)).estimate).toEqual(
          estimateCorporateTax({
            period: current.fiscalYear,
            pretaxIncome: current.pretaxIncome,
            lossCarryforward: current.lossCarryforward,
            local: DEFAULT_LOCAL_TAX,
          }),
        );
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });
});
