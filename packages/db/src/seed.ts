import type { CalendarDate } from "@niho-finance/ledger";
import type { Prisma, PrismaClient } from "./prisma";
import { appendAuditLog } from "./audit";
import { startingFeatures } from "./company-features";
import { features } from "./features";
import { toDbDate } from "./dates";
import { newId } from "./ids";

export const SEED_ACTOR = "seed";

export const SEED_COMPANY = {
  name: "架空商会株式会社",
  nameKana: "カクウショウカイ",
  address: "東京都架空区見本町 1-2-3",
  representative: "代表取締役 架空 太郎",
  foundedOn: "2026-11-02" satisfies CalendarDate,
  fiscalYearStartMonth: 4,
} as const;

export const SEED_FISCAL_YEAR = {
  no: 1,
  startDate: "2026-11-02",
  endDate: "2027-03-31",
} as const satisfies { no: number; startDate: CalendarDate; endDate: CalendarDate };

export interface SeedResult {
  /** `false` when the database already had a company (the seed never runs twice). */
  seeded: boolean;
  companyId: string;
  fiscalYearId: string;
  entryCount: number;
  /** A book seeded before the statements existed got the rules and statement lines (no entries). */
  statementsAdded?: boolean;
}

export async function seedDatabase(
  prisma: PrismaClient,
  options: { withoutEntries?: boolean } = {},
): Promise<SeedResult> {
  return prisma.$transaction((tx) => seedInTransaction(tx, options.withoutEntries), {
    maxWait: 10_000,
    timeout: 120_000,
  });
}

async function seedInTransaction(
  tx: Prisma.TransactionClient,
  withoutEntries = false,
): Promise<SeedResult> {
  const seed = features.find((feature) => feature.seed)?.seed;
  const existing = await tx.company.findFirst({ select: { id: true } });
  const companyId = existing?.id ?? newId();
  if (!existing) {
    await tx.company.create({
      data: {
        id: companyId,
        ...SEED_COMPANY,
        ...startingFeatures(),
        foundedOn: toDbDate(SEED_COMPANY.foundedOn),
      },
    });
    for (const feature of features) await feature.onCompanyCreated?.(tx, SEED_ACTOR);
    await tx.user.create({
      data: {
        id: newId(),
        email: "owner@example.com",
        name: "架空 太郎",
        role: "owner",
        acceptedAt: new Date(),
      },
    });
  }
  if (seed) return seed(tx, companyId, !!existing, withoutEntries);
  if (!existing) {
    const employeeId = newId();
    await tx.employee.create({
      data: {
        id: employeeId,
        name: "架空 花子",
        kind: "employee",
        hiredOn: toDbDate(SEED_COMPANY.foundedOn),
        payrollReady: false,
        basePay: 0n,
        commuteAllowance: 0n,
        socialInsured: false,
        employmentInsured: false,
        taxColumn: "kou",
      },
    });
    await appendAuditLog(tx, {
      actor: SEED_ACTOR,
      action: "seed.apply",
      entity: "company",
      entityId: companyId,
      after: { employeeId },
    });
  }
  return { seeded: !existing, companyId, fiscalYearId: "", entryCount: 0 };
}
