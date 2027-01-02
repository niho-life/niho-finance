// Requires features: payroll
import {
  aggregateSocialInsurance,
  parseBonusRunItems,
  parsePayrollRunItems,
  parseYearMonth,
  shiftYearMonth,
  type SocialInsurancePremiums,
} from "@niho-finance/payroll";
import type { Db } from "./audit";
import { getCompanyFeatures } from "./company-features";

export async function payAverage(db: Db) {
  if (!(await getCompanyFeatures(db)).payroll) return null;
  // A bonus is often confirmed before the pay of the same month.
  const last = { orderBy: { payMonth: "desc" }, select: { payMonth: true } } as const;
  const latest = (
    await Promise.all([db.payrollRun.findFirst(last), db.payrollBonusRun.findFirst(last)])
  )
    .flatMap((run) => run?.payMonth ?? [])
    .sort()
    .at(-1);
  if (!latest) return null;
  const payMonth = { gte: shiftYearMonth(parseYearMonth(latest), -11), lte: latest };
  const [runs, bonuses, attendance] = await Promise.all([
    db.payrollRun.findMany({ where: { payMonth }, select: { items: true, payMonth: true } }),
    db.payrollBonusRun.findMany({ where: { payMonth }, select: { items: true } }),
    db.attendanceSummary.findMany({
      where: { payMonth, workedMinutes: { gt: 0 } },
      select: { employeeId: true, payMonth: true, workedMinutes: true },
    }),
  ]);
  const worked = new Map(
    attendance.map((a) => [a.payMonth + ":" + a.employeeId, a.workedMinutes!]),
  );
  const paid = new Set<string>();
  const people = new Set<string>();
  const months = new Set<string>();
  let minutes = 0n;
  let cost = 0n;
  for (const run of runs) {
    const premiums: SocialInsurancePremiums[] = [];
    const extras = new Map<string, SocialInsurancePremiums[]>();
    for (const { employeeId, result } of parsePayrollRunItems(run.items)) {
      paid.add(employeeId);
      const duration = worked.get(run.payMonth + ":" + employeeId);
      if (!duration) continue;
      months.add(run.payMonth);
      people.add(employeeId);
      minutes += BigInt(duration);
      cost += result.grossPay;
      premiums.push(result.socialInsurance);
      const extra = result.extraPremium;
      if (extra) {
        const list = extras.get(extra.premiumMonth) ?? [];
        list.push(extra.socialInsurance);
        extras.set(extra.premiumMonth, list);
      }
    }
    cost += aggregateSocialInsurance(premiums).employerTotal;
    for (const list of extras.values()) cost += aggregateSocialInsurance(list).employerTotal;
  }
  if (!minutes) return null;
  for (const bonus of bonuses) {
    const items = parseBonusRunItems(bonus.items).filter((item) => people.has(item.employeeId));
    for (const { result } of items) cost += result.bonus;
    cost += aggregateSocialInsurance(
      items.map((item) => item.result.socialInsurance),
    ).employerTotal;
  }
  return {
    rate: (cost * 60n) / minutes,
    months: months.size,
    people: people.size,
    excluded: paid.size - people.size,
  };
}
