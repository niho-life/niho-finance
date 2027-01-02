import { getCompany, getSetupProgress, todayInJapan } from "@niho-finance/db";
import { features } from "@/features";
import { redirect } from "next/navigation";
import { cache } from "react";
import { db } from "./data";

export const loadSetupProgress = cache(async () => getSetupProgress(await db()));

/** The app needs the setup's steps 1–3 (会社情報・会計期間・勘定科目); otherwise the wizard opens. */
export async function requireSetupReady(): Promise<void> {
  const progress = await loadSetupProgress();
  if (!progress.ready) redirect("/setup");
}

export interface ShellContext {
  today: ReturnType<typeof todayInJapan>;
  companyName: string | null;
  /** 第 n 期 of today. */
  fiscalYearNo: number | null;
}

export const loadShell = cache(async (): Promise<ShellContext> => {
  const prisma = await db();
  const today = todayInJapan();
  const company = await getCompany(prisma);
  const fiscalYearNo = await features
    .find((feature) => feature.fiscalYearNo)
    ?.fiscalYearNo?.(prisma, today);
  return { today, companyName: company?.name ?? null, fiscalYearNo: fiscalYearNo ?? null };
});
