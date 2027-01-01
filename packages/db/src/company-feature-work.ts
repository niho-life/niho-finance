import type { Db } from "./audit";
import type { CompanyFeatureKey } from "./company-features";
import { features } from "./features";

/** Work left in each feature, shown before it is turned off. The work itself stays reachable. */
export async function countOpenFeatureWork(db: Db): Promise<Record<CompanyFeatureKey, number>> {
  const counts = await Promise.all(features.map((feature) => feature.openWork(db)));
  const total: Record<CompanyFeatureKey, number> = {
    invoicing: 0,
    payables: 0,
    expenseRequests: 0,
    preapproval: 0,
    paidLeave: 0,
    attendance: 0,
    payroll: 0,
    planning: 0,
    chatNotifications: 0,
    monthlyAdjustments: 0,
    externalApi: 0,
  };
  for (const count of counts) {
    for (const key of Object.keys(count) as CompanyFeatureKey[]) total[key] += count[key] ?? 0;
  }
  return total;
}
