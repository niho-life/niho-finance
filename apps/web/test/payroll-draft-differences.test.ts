import { describe, expect, it } from "vitest";
import {
  payrollDraftDefaultDifferences,
  restorePayrollRunDraft,
  type RunDraft,
} from "../app/(app)/payroll/runs/new/run-draft";

const defaults: RunDraft = {
  paymentDate: "2026-12-25",
  wageCutoffDate: "",
  daysOff: "",
  extraWorkdays: "",
  premiumTiming: "next_month",
  payFromWalletId: "",
  withholdingSpecialDue: false,
  residentTaxSpecialDue: false,
  items: [
    {
      employeeId: "employee-1",
      allowances: [
        { id: "overtime", amount: "0" },
        { id: "fixed", amount: "5000" },
      ],
      taxablePay: "300000",
      commuteAllowance: "12000",
      residentTax: "18000",
      salaryCorrection: "",
      incomeTaxAdjustment: "",
      socialInsuranceAdjustment: "",
      adjustmentNote: "",
    },
  ],
};

describe("payrollDraftDefaultDifferences", () => {
  it("shows restored values that differ from current defaults and ignores fixed allowances", () => {
    const restored: RunDraft = {
      ...defaults,
      items: [
        {
          ...defaults.items[0]!,
          taxablePay: "280000",
          commuteAllowance: "15,000",
          allowances: [
            { id: "overtime", amount: "45000" },
            { id: "fixed", amount: "5000" },
          ],
        },
      ],
    };

    expect(
      payrollDraftDefaultDifferences(defaults, restored, [{ id: "overtime", name: "時間外手当" }]),
    ).toEqual([
      {
        employeeId: "employee-1",
        fields: [
          { label: "基本給／役員報酬", draft: "280000", defaultValue: "300000" },
          { label: "通勤手当", draft: "15,000", defaultValue: "12000" },
          { label: "時間外手当", draft: "45000", defaultValue: "0" },
        ],
      },
    ]);
  });

  it("does not restore fixed allowances as employee inputs", () => {
    const saved: RunDraft = {
      ...defaults,
      premiumTiming: "same_month",
      items: [
        {
          ...defaults.items[0]!,
          allowances: [
            { id: "overtime", amount: "45000" },
            { id: "fixed", amount: "10000" },
          ],
        },
      ],
    };

    const restored = restorePayrollRunDraft(
      defaults,
      saved,
      [
        { id: "overtime", fixed: false },
        { id: "fixed", fixed: true },
      ],
      true,
    );

    expect(restored.premiumTiming).toBe(defaults.premiumTiming);
    expect(restored.items[0]?.allowances).toEqual([{ id: "overtime", amount: "45000" }]);
  });

  it("treats formatted equivalent amounts as the same value", () => {
    const formatted: RunDraft = {
      ...defaults,
      items: [{ ...defaults.items[0]!, taxablePay: "300,000" }],
    };

    expect(payrollDraftDefaultDifferences(defaults, formatted, [])).toEqual([]);
  });
});
