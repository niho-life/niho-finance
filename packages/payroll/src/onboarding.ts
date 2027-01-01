import { addDays, type CalendarDate } from "@niho-finance/ledger";
import { yearMonthOf, shiftYearMonth } from "./month";
import { PAYROLL_RULE_KEY_PREFIX } from "./payment-keys";

export const ONBOARDING_STEPS = [
  "本人と住所",
  "家族と緊急連絡先",
  "年金と雇用保険",
  "通勤と振込先",
  "前の勤務先",
  "確認と提出",
] as const;

export const ONBOARDING_CHECKS = [
  { key: "tax", name: "扶養控除等申告書を受け取る" },
  { key: "previous", name: "前職の源泉徴収票を受け取る" },
  { key: "resident", name: "住民税の切替を確かめる" },
  { key: "insurance", name: "資格取得届を提出する" },
] as const;

export const EMPLOYMENT_TYPES = ["permanent", "fixed_term", "part_time", "officer"] as const;
export const EMPLOYMENT_LABELS = {
  permanent: "正社員",
  fixed_term: "有期雇用",
  part_time: "パート・アルバイト",
  officer: "役員",
} as const;

export function hireFilingSlots(input: {
  employeeId: string;
  name: string;
  hiredOn: CalendarDate;
  insuredFrom: CalendarDate | null;
  socialInsured: boolean;
  employmentInsured: boolean;
}) {
  const { employeeId, name, hiredOn } = input;
  const prefix = `${PAYROLL_RULE_KEY_PREFIX}hire.${employeeId}`;
  const slots: { ruleKey: string; dueDate: CalendarDate; title: string }[] = [];
  if (input.socialInsured) {
    slots.push({
      ruleKey: `${prefix}.social_insurance`,
      dueDate: addDays(input.insuredFrom ?? hiredOn, 5),
      title: `${name} 健康保険・厚生年金の資格取得届`,
    });
  }
  if (input.employmentInsured) {
    slots.push({
      ruleKey: `${prefix}.employment_insurance`,
      dueDate: `${shiftYearMonth(yearMonthOf(hiredOn), 1)}-10`,
      title: `${name} 雇用保険の資格取得届`,
    });
  }
  return slots;
}
