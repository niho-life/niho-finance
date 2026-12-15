import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { PrismaClient } from "../src/prisma";
import { beforeAll, describe, expect, it } from "vitest";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";

const migrationSql = readFileSync(
  fileURLToPath(
    new URL(
      "../prisma/migrations/20261215140000_account_note_guidance/migration.sql",
      import.meta.url,
    ),
  ),
  "utf8",
);

class Rollback extends Error {}

describe.skipIf(!hasTestDatabase)("account note guidance migration", () => {
  let prisma: PrismaClient;

  beforeAll(() => {
    prisma = testPrisma();
  });

  it("updates only exact code and old-note matches, preserves custom notes, and audits once", async () => {
    await expect(
      prisma.$transaction(async (tx) => {
        const matched = await tx.account.findUniqueOrThrow({ where: { code: "5100" } });
        const customized = await tx.account.findUniqueOrThrow({ where: { code: "5300" } });
        const wrongCode = await tx.account.findUniqueOrThrow({ where: { code: "5490" } });
        const journalEntries = await tx.journalEntry.findMany({ orderBy: { id: "asc" } });
        const journalLines = await tx.journalLine.findMany({ orderBy: { id: "asc" } });
        const taxCategories = await tx.taxCategory.findMany({ orderBy: { code: "asc" } });
        const taxRateRules = await tx.taxRateRule.findMany({ orderBy: { id: "asc" } });

        await tx.account.update({
          where: { id: matched.id },
          data: { note: "法人への外注。個人の業務委託は 5110" },
        });
        await tx.account.update({
          where: { id: customized.id },
          data: { note: "当社では契約書を確認して選ぶ" },
        });
        await tx.account.update({
          where: { id: wrongCode.id },
          data: { note: "居住用は非課税（purchase_exempt）" },
        });

        const inserted = await tx.$executeRawUnsafe(migrationSql);
        expect(inserted).toBe(1);
        expect(await tx.account.findUniqueOrThrow({ where: { id: matched.id } })).toMatchObject({
          note: "法人への外注。個人への委託は業務委託費",
          defaultTaxCategoryCode: matched.defaultTaxCategoryCode,
        });
        expect((await tx.account.findUniqueOrThrow({ where: { id: customized.id } })).note).toBe(
          "当社では契約書を確認して選ぶ",
        );
        expect((await tx.account.findUniqueOrThrow({ where: { id: wrongCode.id } })).note).toBe(
          "居住用は非課税（purchase_exempt）",
        );

        const audits = await tx.auditLog.findMany({
          where: {
            actor: "system",
            action: "account.update",
            entity: "account",
            entityId: { in: [matched.id, customized.id, wrongCode.id] },
            reason: "既定の科目の説明を更新",
          },
          orderBy: { id: "asc" },
        });
        expect(audits).toHaveLength(1);
        expect(audits[0]).toMatchObject({
          entityId: matched.id,
          before: { note: "法人への外注。個人の業務委託は 5110" },
          after: { note: "法人への外注。個人への委託は業務委託費" },
        });
        expect(audits[0]?.id).toMatch(/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/);

        expect(await tx.$executeRawUnsafe(migrationSql)).toBe(0);
        expect(
          await tx.auditLog.count({
            where: {
              action: "account.update",
              entityId: matched.id,
              reason: "既定の科目の説明を更新",
            },
          }),
        ).toBe(1);
        expect(await tx.journalEntry.findMany({ orderBy: { id: "asc" } })).toEqual(journalEntries);
        expect(await tx.journalLine.findMany({ orderBy: { id: "asc" } })).toEqual(journalLines);
        expect(await tx.taxCategory.findMany({ orderBy: { code: "asc" } })).toEqual(taxCategories);
        expect(await tx.taxRateRule.findMany({ orderBy: { id: "asc" } })).toEqual(taxRateRules);

        throw new Rollback();
      }),
    ).rejects.toBeInstanceOf(Rollback);
  });
});
