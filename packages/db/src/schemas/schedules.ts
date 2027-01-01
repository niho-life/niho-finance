import { isRecurringMonth } from "@niho-finance/ledger";
import { z } from "zod";

export const expenseScheduleSchema = z.object({
  startMonth: z.string().refine(isRecurringMonth, "開始月を確認してください"),
  months: z.number().int().min(2).max(120),
  taxTiming: z.enum(["monthly", "at_payment"]).default("monthly"),
});
export type { ExpenseScheduleInput } from "@niho-finance/ledger";
