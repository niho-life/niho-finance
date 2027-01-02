import type { FrozenBudgetLine } from "@niho-finance/reports";
import { z } from "zod";
import type { Db } from "./audit";
import { requireCompanyRow } from "./settings-read";

export const frozenLines = z.array(
  z.object({
    layer: z.enum(["order", "recurring", "prospect", "orderCost"]).optional(),
    month: z.string(),
    accountId: z.string(),
    segmentId: z.string().nullable(),
    amount: z
      .string()
      .regex(/^-?\d+$/)
      .transform(BigInt),
  }),
);

export async function loadFrozenBudget(
  db: Db,
  fiscalYearId: string,
  planId?: string,
): Promise<FrozenBudgetLine[]> {
  const plan = planId ? { planId } : { plan: { companyId: (await requireCompanyRow(db)).id } };
  const saved = await db.cashPlanVersion.findFirst({
    where: { ...plan, kind: "budget", key: fiscalYearId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  return saved ? frozenLines.parse(saved.values) : [];
}
