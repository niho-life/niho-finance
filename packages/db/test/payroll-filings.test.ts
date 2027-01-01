import { describe, expect, it, vi } from "vitest";
import type { Db } from "../src/audit";
import { filingRemuneration } from "../src/payroll-filings";

describe("payroll filing remuneration", () => {
  it("uses coverage in the pay month and excludes the pension after age 70", async () => {
    const base = {
      payrollReady: true,
      kind: "employee",
      socialInsured: true,
      insuredFrom: new Date("2026-05-01T00:00:00Z"),
      leftOn: null,
      hiredOn: null,
      healthSmr: 300000n,
      pensionSmr: 280000n,
      shortTime: "regular",
      commuteKm: { toNumber: () => 0 },
    };
    const employees = [
      { ...base, id: "a", name: "架空 A", birthDate: new Date("1990-01-01T00:00:00Z") },
      { ...base, id: "b", name: "架空 B", birthDate: new Date("1956-01-01T00:00:00Z") },
    ];
    const items = employees.map(({ id, name }) => ({
      employeeId: id,
      name,
      kind: "employee",
      input: {
        coverage: { health: false, pension: false },
        standardRemuneration: { health: 300000n, pension: 280000n },
        taxablePay: 300000n,
        nonTaxablePay: 0n,
      },
    }));
    const db = {
      employee: { findMany: vi.fn().mockResolvedValue(employees) },
      assessmentDays: { findMany: vi.fn().mockResolvedValue([]) },
      wagePeriod: { findMany: vi.fn().mockResolvedValue([]) },
      journalEntry: { findMany: vi.fn().mockResolvedValue([{ id: "entry" }]) },
      payrollBonusRun: { findMany: vi.fn().mockResolvedValue([]) },
    } as unknown as Db;
    const result = await filingRemuneration(db, [
      { payMonth: "2026-05", items },
    ] as unknown as Parameters<typeof filingRemuneration>[1]);
    expect(result.find((row) => row.employeeId === "a")?.input).toMatchObject({
      total: 300000n,
      health: 300000n,
      pension: 280000n,
    });
    expect(result.find((row) => row.employeeId === "b")?.input).toMatchObject({
      total: 300000n,
      health: 300000n,
      pension: 0n,
    });
  });
});
