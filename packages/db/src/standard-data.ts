import { type Db } from "./audit";

export async function hasStandardData(db: Db): Promise<boolean> {
  const [accounts, taxCategories, segments] = [
    await db.account.count(),
    await db.taxCategory.count(),
    await db.segment.count(),
  ];
  return accounts > 0 && taxCategories > 0 && segments > 0;
}
