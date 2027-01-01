import type { Db } from "./audit";
import { COMPANY_FEATURES, featureRecord, type CompanyFeatureKey } from "./company-features";
import { features } from "./features";

/** Work left in each feature, shown before it is turned off. The work itself stays reachable. */
export async function countOpenFeatureWork(db: Db): Promise<Record<CompanyFeatureKey, number>> {
  const counts = await Promise.all(features.map((feature) => feature.openWork(db)));
  const total = featureRecord("key", () => 0);
  for (const count of counts) {
    for (const { key } of COMPANY_FEATURES) total[key] += count[key] ?? 0;
  }
  return total;
}
