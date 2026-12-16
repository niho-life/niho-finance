import type { PremiumTiming } from "@niho-finance/payroll";
import { parseYenInput } from "@niho-finance/ledger";

/** One person's amounts as typed (the master data stays on the server). */
export interface RunItemDraft {
  employeeId: string;
  allowances: { id: string; amount: string }[];
  taxablePay: string;
  commuteAllowance: string;
  residentTax: string;
  salaryCorrection: string;
  incomeTaxAdjustment: string;
  socialInsuranceAdjustment: string;
  adjustmentNote: string;
}

export interface RunDraft {
  paymentDate: string;
  wageCutoffDate: string;
  daysOff: string;
  extraWorkdays: string;
  premiumTiming: PremiumTiming;
  /** "" = 未払金〔給与〕. */
  payFromWalletId: string;
  withholdingSpecialDue: boolean;
  residentTaxSpecialDue: boolean;
  /** One per active employee, in the order of `employees`. */
  items: RunItemDraft[];
}

type SavedRunDraft = Omit<RunDraft, "items"> & {
  items: (Omit<RunItemDraft, "salaryCorrection"> & { salaryCorrection?: string })[];
};

export interface PayrollDraftDefaultDifference {
  employeeId: string;
  fields: { label: string; draft: string; defaultValue: string }[];
}

/** Restores saved inputs while leaving fixed allowances to the current server-side defaults. */
export function restorePayrollRunDraft(
  defaults: RunDraft,
  saved: SavedRunDraft,
  allowances: readonly { id: string; fixed: boolean }[],
  premiumTimingLocked: boolean,
): RunDraft {
  return {
    ...saved,
    premiumTiming: premiumTimingLocked ? defaults.premiumTiming : saved.premiumTiming,
    items: defaults.items.map((item) => {
      const savedItem = saved.items.find((row) => row.employeeId === item.employeeId);
      if (!savedItem) return item;
      const savedAmounts = new Map(savedItem.allowances.map(({ id, amount }) => [id, amount]));
      const defaultAmounts = new Map(item.allowances.map(({ id, amount }) => [id, amount]));
      return {
        ...item,
        ...savedItem,
        salaryCorrection: savedItem.salaryCorrection ?? item.salaryCorrection,
        allowances: allowances
          .filter(({ fixed }) => !fixed)
          .map(({ id }) => ({ id, amount: savedAmounts.get(id) ?? defaultAmounts.get(id) ?? "" })),
      };
    }),
  };
}

/** Saved employee inputs that differ from the current ledger defaults, excluding fixed allowances. */
export function payrollDraftDefaultDifferences(
  defaults: RunDraft,
  draft: RunDraft,
  allowances: readonly { id: string; name: string }[],
): PayrollDraftDefaultDifference[] {
  const money = (value: string) => parseYenInput(value, { allowNegative: true });
  const fields: readonly {
    key: "taxablePay" | "commuteAllowance" | "residentTax";
    label: string;
  }[] = [
    { key: "taxablePay", label: "基本給／役員報酬" },
    { key: "commuteAllowance", label: "通勤手当" },
    { key: "residentTax", label: "住民税" },
  ];

  return defaults.items.flatMap((defaultItem) => {
    const current = draft.items.find(({ employeeId }) => employeeId === defaultItem.employeeId);
    if (!current) return [];
    const differences: PayrollDraftDefaultDifference["fields"] = [];
    for (const { key, label } of fields) {
      if (money(current[key]) !== money(defaultItem[key])) {
        differences.push({ label, draft: current[key], defaultValue: defaultItem[key] });
      }
    }
    const currentAllowances = new Map(current.allowances.map(({ id, amount }) => [id, amount]));
    const defaultAllowances = new Map(defaultItem.allowances.map(({ id, amount }) => [id, amount]));
    for (const allowance of allowances) {
      const currentAmount = currentAllowances.get(allowance.id) ?? "";
      const defaultAmount = defaultAllowances.get(allowance.id) ?? "";
      if (money(currentAmount) !== money(defaultAmount)) {
        differences.push({
          label: allowance.name,
          draft: currentAmount,
          defaultValue: defaultAmount,
        });
      }
    }
    return differences.length ? [{ employeeId: defaultItem.employeeId, fields: differences }] : [];
  });
}

function dayList(input: string) {
  return input
    .normalize("NFKC")
    .split(/[,、\s]+/)
    .filter(Boolean)
    .map(Number);
}

export function toInput(payMonth: string, draft: RunDraft) {
  return {
    payMonth,
    paymentDate: draft.paymentDate,
    wageCutoffDate: draft.wageCutoffDate,
    daysOff: dayList(draft.daysOff),
    extraWorkdays: dayList(draft.extraWorkdays),
    premiumTiming: draft.premiumTiming,
    payFromWalletId: draft.payFromWalletId,
    withholdingSpecialDue: draft.withholdingSpecialDue,
    residentTaxSpecialDue: draft.residentTaxSpecialDue,
    items: draft.items.map((item) => ({ ...item })),
  };
}
