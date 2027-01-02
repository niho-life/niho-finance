import { z } from "zod";
import { aiAccounting, aiDates, aiId, aiList, aiTool, aiYen, type AiContext } from "../ai-tools";
import { listOpenPayables } from "../payables";
import { listExpenseReports } from "../expense-reports";
import { todayInJapan } from "../dates";
import type { Db } from "../audit";

const open = (db: Db, ctx: AiContext) => listOpenPayables(db, ctx.today, { excludePayroll: true });
export async function aiPayableTotal(db: Db, ctx: AiContext) {
  if (!ctx.enabled.payables || !aiAccounting(ctx.user)) return {};
  return { payable: aiYen((await open(db, ctx)).reduce((s, r) => s + r.remaining, 0n)) };
}
export const aiPayables = aiTool({
  name: "list_payables",
  title: "支払予定",
  description: "支払期限と取引先で未払いの請求を絞ります。",
  area: "payables",
  allowed: (u, e) => e.payables && aiAccounting(u),
  input: z.strictObject({
    ...aiDates,
    partnerId: aiId.optional(),
    overdue: z.boolean().optional(),
  }),
  async run(db, ctx, input) {
    const rows = (await open(db, ctx)).filter(
      (r) =>
        (!input.partnerId || r.partnerId === input.partnerId) &&
        (!input.from || (r.dueDate && r.dueDate >= input.from)) &&
        (!input.to || (r.dueDate && r.dueDate <= input.to)) &&
        (!input.overdue || r.overdue),
    );
    const items = rows.slice(0, 50).map((r) => ({
      id: r.documentId,
      partnerId: r.partnerId,
      partnerName: r.partnerId ? r.partnerName : null,
      dueDate: r.dueDate,
      overdue: r.overdue,
      state: r.state,
      amount: aiYen(r.amount),
      paid: aiYen(r.paid),
      remaining: aiYen(r.remaining),
    }));
    const sum = (key: "amount" | "paid" | "remaining") =>
      aiYen(rows.reduce((s, r) => s + r[key], 0n));
    return aiList(
      ctx,
      "/payables",
      items,
      { amount: sum("amount"), paid: sum("paid"), remaining: sum("remaining") },
      rows.length,
    );
  },
});
export async function aiExpenses(db: Db, ctx: AiContext) {
  if (!ctx.enabled.expenseRequests) return { items: [], count: 0 };
  const { own } = await listExpenseReports(db, ctx.user, { claimantOnly: true });
  return {
    items: own.slice(0, 50).map((r) => ({
      kind: "expense",
      id: r.id,
      status: r.status,
      date: todayInJapan(r.updatedAt),
    })),
    count: own.length,
  };
}
