import { describe, expect, it, vi } from "vitest";
import { laborYearRates, calculateLaborYear, type LaborInput } from "@niho-finance/payroll";
import {
  type BackupJson,
  backupTableSpecs,
  readSnapshotTables,
  BACKUP_SNAPSHOT_FORMAT,
  BACKUP_SNAPSHOT_VERSION,
} from "../src/backup";
import { toAuditJson, type Db } from "../src/audit";
import { readLaborYear, loadLaborRenewal } from "../src/labor-renewal";
import type { LaborInsuranceYear } from "../src/prisma";

const input: LaborInput = {
  year: 2026,
  since: null,
  previousRates: laborYearRates(2025, "98", "general")!,
  rates: laborYearRates(2026, "98", "general")!,
  wages: [
    {
      employeeId: "worker",
      name: "架空の兼務役員",
      officer: true,
      insured: true,
      amount: 500000n,
      withheld: 2500n,
      cutoff: "2026-03-31",
      paymentDate: "2026-04-25",
      bonus: false,
      prior: true,
    },
  ],
  adjustments: [{ employeeId: "worker", labor: 300000n, employment: 200000n, reason: "兼務部分" }],
  declared: 7000n,
  forecast: null,
  refund: true,
  installments: false,
};
describe("年度更新の保存版", () => {
  it("控えの金額と料率、調整理由、支給日を復元する", () => {
    const { year, since, rates, previousRates, wages, ...choices } = input;
    const result = calculateLaborYear(input);
    const row = {
      id: "year",
      year,
      version: 1,
      estimated: result.estimate.total,
      installments: false,
      createdAt: new Date("2026-07-01"),
      snapshot: toAuditJson({
        since,
        rates,
        previousRates,
        wages,
        choices,
        previousVersion: null,
        result,
      }),
    };
    const saved = readSnapshotTables(
      {
        format: BACKUP_SNAPSHOT_FORMAT,
        version: BACKUP_SNAPSHOT_VERSION,
        exportedAt: row.createdAt.toISOString(),
        migration: null,
        tables: {
          labor_insurance_year: [
            {
              id: row.id,
              year,
              version: 1,
              installments: false,
              created_at: row.createdAt.toISOString(),
              estimated: String(row.estimated),
              snapshot: row.snapshot as BackupJson,
            },
          ],
        },
      },
      backupTableSpecs(),
    ).get("labor_insurance_year")![0] as LaborInsuranceYear;
    expect(saved).toEqual(row);
    expect(readLaborYear(saved).result).toEqual(result);
  });
  it("導入前の給与だけでも賃金を集計し、料率の無い年度を示す", async () => {
    const db = {
      company: {
        findFirst: vi.fn().mockResolvedValue({
          laborInsuranceNumber: "fictional",
          workersCompensationIndustry: "98",
          payrollEnabled: true,
        }),
      },
      payrollSettings: {
        findUnique: vi.fn().mockResolvedValue({ employmentInsuranceBusiness: "general" }),
      },
      laborInsuranceYear: { findFirst: vi.fn().mockResolvedValue(null) },
      payrollRun: { findMany: vi.fn().mockResolvedValue([]) },
      payrollBonusRun: { findMany: vi.fn().mockResolvedValue([]) },
      wagePeriod: { findMany: vi.fn().mockResolvedValue([]) },
      journalEntry: { findMany: vi.fn().mockResolvedValue([]) },
      employee: {
        findFirst: vi.fn().mockResolvedValue({ hiredOn: new Date("2026-03-01") }),
        findMany: vi
          .fn()
          .mockResolvedValue([
            { id: "worker", name: "架空甲", employmentInsured: true, kind: "employee" },
          ]),
      },
      priorPay: {
        findMany: vi.fn().mockResolvedValue([
          {
            employeeId: "worker",
            kind: "monthly",
            paymentDate: new Date("2026-04-25"),
            startsOn: new Date("2026-03-01"),
            endsOn: new Date("2026-03-31"),
            taxablePay: 300000n,
            nonTaxablePay: 0n,
            employmentInsurance: 1500n,
            socialInsurance: 0n,
          },
        ]),
      },
    } as unknown as Db;
    const full = await loadLaborRenewal(db, 2026);
    expect(full.result?.persons[0]).toMatchObject({ name: "架空甲", labor: 300000n });
    // One month since the insurance began, not twelve.
    expect(full).toMatchObject({ applies: true, result: { workers: 1, withheld: 1500n } });
    expect((await loadLaborRenewal(db, 2025)).applies).toBe(false);
    expect((await loadLaborRenewal(db, 2027)).problems).toEqual([
      { message: "2027年度の労働保険料率が未登録", href: "/payroll/settings" },
    ]);
  });
});
