import { payrollResource } from "../resources";
import { fromDbDate, toStoredRun, toStoredBonusRun } from "@niho-finance/db";
import { z } from "zod";
import { dateRange, dates, pageInput, pageOf, pageOutput, safeYen, updated, yen } from "../fields";
import { defineOperation, type OperationGroup } from "../operation";
import { missing } from "./books";

const read = {
  method: "GET",
  scope: "payroll:read",
  access: "payroll",
  feature: "payroll",
} as const;
const id = z.string();
const summary = z.object({
  id,
  kind: z.enum(["monthly", "bonus"]),
  payMonth: z.string(),
  paymentDate: z.iso.date(),
  confirmedAt: z.iso.datetime(),
});
const amount = z.object({ name: z.string(), amount: yen });
const person = z.object({
  employeeId: id,
  name: z.string(),
  pay: z.array(amount),
  deductions: z.array(amount),
  grossPay: yen,
  totalDeductions: yen,
  netPay: yen,
});
const detail = summary.extend({ employees: z.array(person) });
function header(
  row: { id: string; payMonth: string; paymentDate: Date; confirmedAt: Date },
  kind: "monthly" | "bonus",
) {
  return {
    id: row.id,
    kind,
    payMonth: row.payMonth,
    paymentDate: fromDbDate(row.paymentDate),
    confirmedAt: row.confirmedAt.toISOString(),
  };
}
type Monthly = ReturnType<typeof toStoredRun>["items"][number];
type Bonus = ReturnType<typeof toStoredBonusRun>["items"][number];
function money(name: string, value: bigint) {
  return { name, amount: safeYen(value) };
}
export function payrollEmployee(item: Monthly | Bonus) {
  const { result } = item;
  const deductions = [
    money("健康保険", result.socialInsurance.health.employee),
    money("厚生年金", result.socialInsurance.pension.employee),
    money("雇用保険", result.employmentInsurance?.employee ?? 0n),
    money("所得税", result.incomeTax),
  ];
  const base = {
    employeeId: item.employeeId,
    name: item.name,
    deductions,
    totalDeductions: safeYen(result.totalDeductions),
    netPay: safeYen(result.netPay),
  };
  if ("bonus" in result)
    return { ...base, grossPay: safeYen(result.bonus), pay: [money("賞与", result.bonus)] };
  const { input } = item as Monthly;
  const breakdown = input.breakdown;
  const pay = breakdown
    ? [money("基本給", breakdown.basePay), money("通勤手当", breakdown.commutePay)]
    : [money("課税支給", input.taxablePay), money("非課税支給", input.nonTaxablePay)];
  for (const line of breakdown?.allowances ?? []) {
    if (line.kind === "payment") pay.push(money(line.name, line.amount));
    else if (line.taxable) pay.push(money(line.name, -line.amount));
    else deductions.push(money(line.name, line.amount));
  }
  deductions.push(
    money("住民税", result.residentTax),
    money("所得税調整", result.adjustments.incomeTax),
    money("社会保険調整", result.adjustments.socialInsurance),
  );
  if (result.extraPremium)
    deductions.push(
      money("健康保険追加", result.extraPremium.socialInsurance.health.employee),
      money("厚生年金追加", result.extraPremium.socialInsurance.pension.employee),
    );
  return { ...base, grossPay: safeYen(result.grossPay), pay };
}
const list = defineOperation({
  ...read,
  name: "payroll.list",
  summary: "確定した給与・賞与の一覧",
  path: "/payroll",
  input: z.strictObject({ ...pageInput, ...dates, ...updated }),
  output: pageOutput(detail),
  async run(db, input) {
    const where = {
      paymentDate: dateRange(input),
      confirmedAt: input.updatedFrom ? { gte: new Date(input.updatedFrom) } : undefined,
    };
    const [monthly, bonus] = await Promise.all([
      db.payrollRun.findMany({ where }),
      db.payrollBonusRun.findMany({ where }),
    ]);
    const rows = [
      ...monthly.map((row) => ({ row, kind: "monthly" as const })),
      ...bonus.map((row) => ({ row, kind: "bonus" as const })),
    ].sort((a, b) => a.row.id.localeCompare(b.row.id));
    const page = pageOf(rows, input, (item) => item.row.id);
    return {
      ...page,
      items: page.items.map((item) => ({
        ...header(item.row, item.kind),
        employees: (item.kind === "monthly"
          ? toStoredRun(item.row)
          : toStoredBonusRun(item.row)
        ).items.map(payrollEmployee),
      })),
    };
  },
});
const get = defineOperation({
  ...read,
  name: "payroll.get",
  summary: "確定した給与・賞与の詳細",
  path: "/payroll/{id}",
  input: z.strictObject({ id }),
  output: detail,
  async run(db, { id }) {
    const row = await db.payrollRun.findUnique({ where: { id } });
    if (row)
      return { ...header(row, "monthly"), employees: toStoredRun(row).items.map(payrollEmployee) };
    const bonus = await db.payrollBonusRun.findUnique({ where: { id } });
    if (!bonus) return missing();
    return {
      ...header(bonus, "bonus"),
      employees: toStoredBonusRun(bonus).items.map(payrollEmployee),
    };
  },
});
export const payrollOperations = {
  resource: payrollResource.resource,
  label: payrollResource.label,
  operations: [list, get],
} as const satisfies OperationGroup;
