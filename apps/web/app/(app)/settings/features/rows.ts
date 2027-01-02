import {
  availableCompanyFeatures,
  countOpenFeatureWork,
  requiredFeature,
  type PrismaClient,
} from "@niho-finance/db";
import { loadCompanyFeatures } from "@/lib/data";
import type { FeatureRow } from "./feature-list";

export async function loadFeatureRows(prisma: PrismaClient): Promise<FeatureRow[]> {
  const [features, open] = await Promise.all([loadCompanyFeatures(), countOpenFeatureWork(prisma)]);
  return availableCompanyFeatures()
    .filter((feature) => features.books || requiredFeature(feature)?.key !== "books")
    .map((feature) => {
      const { key, label, contents } = feature;
      const required = requiredFeature(feature);
      return {
        key,
        label,
        contents,
        enabled: features[key],
        blockedBy: required && !features[required.key] ? required.label : null,
        openCount: open[key],
      };
    });
}
