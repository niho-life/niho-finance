import { z } from "zod";
import type { Prisma } from "./prisma";

export const expenseReportHistorySchema = z.array(
  z.object({
    action: z.string(),
    at: z.string(),
    by: z.string(),
    reason: z.string().optional(),
  }),
);

export type ExpenseReportHistoryEntry = z.infer<typeof expenseReportHistorySchema>[number];

export function expenseReportHistory(history: Prisma.JsonValue): ExpenseReportHistoryEntry[] {
  return expenseReportHistorySchema.parse(history);
}
