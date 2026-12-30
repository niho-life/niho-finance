import { describe, expect, it } from "vitest";
import {
  confirmPayrollRun,
  createEmployee,
  listCalendarItems,
  loadPayrollDraft,
  loadWithholdingSlipValues,
} from "../src";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";

describe.skipIf(!hasTestDatabase)("源泉所得税の納付書", () => {
  it("uses the ten confirmed payees and creates a calendar source even with zero withholding", async () => {
    const db = testPrisma();
    const actor = "withholding-fixture@example.com";
    const rollback = new Error("withholding fixture complete");
    await expect(
      db.$transaction(
        async (tx) => {
          await tx.employee.updateMany({ data: { isActive: false } });
          for (let i = 0; i < 10; i++)
            await createEmployee(
              tx,
              {
                name: `架空 給与${i + 1}`,
                kind: "employee",
                birthDate: "1990-04-01",
                hiredOn: "2026-11-02",
                basePay: "70000",
                commuteAllowance: "2000",
                socialInsured: false,
                employmentInsured: false,
                taxColumn: "kou",
                dependents: "0",
                residentTax: "0",
              },
              { actor, today: "2026-12-01" },
            );
          const wallet = await tx.wallet.findFirstOrThrow({ where: { isActive: true } });
          const { input } = await loadPayrollDraft(tx, "2026-12");
          const confirmed = await confirmPayrollRun(
            tx,
            {
              ...input,
              paymentDate: "2026-12-25",
              withholdingSpecialDue: false,
              payFromWalletId: wallet.id,
            },
            { actor },
          );
          const values = await loadWithholdingSlipValues(tx, "2026-12");
          expect(values).toMatchObject({
            hasPayments: true,
            confirmCashDate: false,
            totals: { taxDue: 0n },
          });
          expect(values?.rows.find((row) => row.kind === "salary")).toMatchObject({
            headcount: confirmed.totals.headcount,
            last: "2026-12-25",
            pay: 700_000n,
            gross: confirmed.totals.grossPay,
            tax: confirmed.totals.incomeTax,
          });
          const groups = await listCalendarItems(tx, { payrollDetail: true });
          expect(
            groups.flatMap(({ open }) => open).find((row) => row.withholdingPeriod === "2026-12"),
          ).toMatchObject({ dueDate: "2027-01-10" });
          throw rollback;
        },
        { timeout: 30_000 },
      ),
    ).rejects.toBe(rollback);
  });
});
