import { describe, expect, it, vi } from "vitest";
import {
  createEmployee,
  listPayrollSchedule,
  loadRetirement,
  postRetirement,
  voidJournalEntryWithOpenDate,
} from "../src";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";

describe.skipIf(!hasTestDatabase)("退職手当の支給", () => {
  it("posts a balanced payment, protects the certificate, and registers withholding deadlines", async () => {
    vi.stubEnv(
      "NIHO_FINANCE_PERSONAL_DATA_KEYS",
      JSON.stringify({
        active: "test",
        keys: { test: Buffer.alloc(32, 5).toString("base64url") },
      }),
    );
    const db = testPrisma();
    const actor = "retirement@example.com";
    const rollback = new Error("fixture complete");
    try {
      await expect(
        db.$transaction(
          async (tx) => {
            const { employee } = await createEmployee(
              tx,
              {
                name: "架空 退任",
                kind: "officer",
                birthDate: "1985-03-01",
                hiredOn: "2023-01-01",
                leftOn: "2026-11-30",
                basePay: "330000",
                commuteAllowance: "0",
                socialInsured: false,
                employmentInsured: false,
                taxColumn: "kou",
                dependents: "0",
                residentTax: "0",
              },
              { actor, today: "2026-12-01" },
            );
            const wallet = await tx.wallet.findFirstOrThrow({ where: { isActive: true } });
            const input = {
              from: "2023-01-01",
              through: "2026-11-30",
              paidOn: "2026-12-01",
              amount: "6000000",
              walletId: wallet.id,
              address: "架空住所",
              januaryAddress: "架空住所",
              municipality: "架空市",
              declared: true,
            };
            const result = await postRetirement(tx, employee.id, input, actor);
            const record = await loadRetirement(tx, employee.id, actor, "export");
            expect(record).toMatchObject({
              row: { id: result.id, incomeTax: 462_002n },
              details: { category: "officer" },
            });
            const entry = await tx.journalEntry.findUniqueOrThrow({
              where: { id: record!.row.journalEntryId },
              include: { lines: true },
            });
            await expect(
              voidJournalEntryWithOpenDate(tx, entry.id, { reason: "確認" }, { actor }),
            ).rejects.toThrow(/退職手当/);
            expect(
              entry.lines.reduce(
                (sum, line) => sum + (line.side === "debit" ? line.amount : -line.amount),
                0n,
              ),
            ).toBe(0n);
            const schedule = await listPayrollSchedule(tx);
            expect(
              schedule.find((row) => row.ruleKey === "payroll.withholding.2026-12"),
            ).toMatchObject({ amount: 462_002n, dueDate: "2027-01-10" });
            const local = await tx.calendarItem.findFirstOrThrow({
              where: { ruleKey: `payroll.retirement.${employee.id}.${result.id}.resident` },
            });
            expect(local.dueDate.toISOString().slice(0, 10)).toBe("2027-01-10");
            await expect(postRetirement(tx, employee.id, input, actor)).rejects.toThrow(/登録済み/);
            throw rollback;
          },
          { timeout: 30_000 },
        ),
      ).rejects.toBe(rollback);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
