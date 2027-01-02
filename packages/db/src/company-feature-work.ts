import type { Db } from "./audit";
import { COMPANY_FEATURES, featureRecord, type CompanyFeatureKey } from "./company-features";
import { externalApi } from "./features/external-api";
import { features } from "./features";

/** Work left in each feature, shown before it is turned off. The work itself stays reachable. */
export async function countOpenFeatureWork(db: Db): Promise<Record<CompanyFeatureKey, number>> {
  const counts: Partial<Record<CompanyFeatureKey, number>>[] = await Promise.all(
    [...features, externalApi].flatMap((feature) =>
      feature.openWork ? [feature.openWork(db)] : [],
    ),
  );
  const total = featureRecord("key", () => 0);
  for (const count of counts) {
    for (const { key } of COMPANY_FEATURES) total[key] += count[key] ?? 0;
  }
  return total;
}
