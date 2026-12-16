import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPayrollEditDraft, savePayrollEditDraft } from "../src";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";

const payMonth = "2098-08";
const input = {
  paymentDate: "2098-08-25",
  wageCutoffDate: "2098-08-20",
  daysOff: "",
  extraWorkdays: "",
  premiumTiming: "next_month" as const,
  payFromWalletId: "",
  withholdingSpecialDue: false,
  residentTaxSpecialDue: false,
  items: [
    {
      employeeId: "fictional-employee",
      allowances: [{ id: "fictional-allowance", amount: "12,345" }],
      taxablePay: "280,000",
      commuteAllowance: "10,000",
      residentTax: "9,000",
      incomeTaxAdjustment: "",
      socialInsuranceAdjustment: "",
      adjustmentNote: "",
    },
  ],
};

describe.skipIf(!hasTestDatabase)("payroll edit draft persistence", () => {
  let db: ReturnType<typeof testPrisma> | undefined;

  beforeAll(() => {
    db = testPrisma();
  });

  afterAll(async () => {
    if (db) await db.payrollEditDraft.deleteMany({ where: { payMonth } });
  });

  it("restores the saved inputs for the same month and rejects a stale revision", async () => {
    await db!.payrollEditDraft.deleteMany({ where: { payMonth } });
    await savePayrollEditDraft(db!, payMonth, input, 0);

    expect(await getPayrollEditDraft(db!, payMonth)).toEqual({ draft: input, revision: 1 });
    await expect(savePayrollEditDraft(db!, payMonth, input, 0)).rejects.toThrow(
      "別の画面で下書きが更新されました",
    );
  });
});
