import { amountKey } from "../../_lib/preview-key";
import type { PremiumTiming } from "@niho-finance/payroll";
import { parseYenInput } from "@niho-finance/ledger";

/** One person's amounts as typed (the master data stays on the server). */
export interface RunItemDraft {
  employeeId: string;
  allowances: { id: string; amount: string }[];
  afterLeave?: boolean;
  payType?: "monthly" | "daily" | "hourly";
  autoBase?: string | undefined;
  autoCommute?: string | undefined;
  commuteDaily?: boolean;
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
      if (!savedItem || !!item.afterLeave !== !!savedItem.afterLeave) return item;
      const savedAmounts = new Map(savedItem.allowances.map(({ id, amount }) => [id, amount]));
      const defaultAmounts = new Map(item.allowances.map(({ id, amount }) => [id, amount]));
      return {
        ...item,
        ...savedItem,
        ...(item.payType ? { payType: item.payType } : {}),
        ...(item.commuteDaily !== undefined ? { commuteDaily: item.commuteDaily } : {}),
        taxablePay:
          item.autoBase !== undefined ||
          (item.payType ?? "monthly") !== (savedItem.payType ?? "monthly")
            ? item.taxablePay
            : savedItem.taxablePay,
        commuteAllowance:
          item.autoCommute !== undefined || !!item.commuteDaily !== !!savedItem.commuteDaily
            ? item.commuteAllowance
            : savedItem.commuteAllowance,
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
    items: draft.items.map(
      ({ autoBase, autoCommute, commuteDaily, payType, afterLeave, ...item }) => ({
        ...item,
        taxablePay:
          (afterLeave || (payType && payType !== "monthly")) && !item.taxablePay.trim()
            ? null
            : item.taxablePay,
        commuteAllowance:
          commuteDaily && !item.commuteAllowance.trim() ? null : item.commuteAllowance,
      }),
    ),
  };
}

/** What the preview was computed for: amounts by value (the fields reformat themselves on blur). */
export function previewKey(payMonth: string, draft: RunDraft): string {
  const input = toInput(payMonth, draft);
  return JSON.stringify({
    ...input,
    items: input.items.map((item) => ({
      ...item,
      taxablePay: item.taxablePay === null ? null : amountKey(item.taxablePay),
      allowances: item.allowances.map(({ id, amount }) => ({ id, amount: amountKey(amount) })),
      commuteAllowance: item.commuteAllowance === null ? null : amountKey(item.commuteAllowance),
      residentTax: amountKey(item.residentTax),
      salaryCorrection: amountKey(item.salaryCorrection),
      incomeTaxAdjustment: amountKey(item.incomeTaxAdjustment),
      socialInsuranceAdjustment: amountKey(item.socialInsuranceAdjustment),
      adjustmentNote: item.adjustmentNote.trim(),
    })),
  });
}
