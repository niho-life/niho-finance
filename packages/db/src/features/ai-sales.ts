import { z } from "zod";
import { aiAccounting, aiDates, aiId, aiList, aiTool, aiYen, type AiContext } from "../ai-tools";
import { listInvoices } from "../invoices";
import type { Db } from "../audit";

async function invoices(db: Db, ctx: AiContext, partner?: string) {
  const { rows } = await listInvoices(db, { status: "active", partner }, 1, {
    today: ctx.today,
    allRows: true,
    pageSize: Number.MAX_SAFE_INTEGER,
  });
  return rows.filter((r) => r.status !== "draft");
}
export async function aiReceivable(db: Db, ctx: AiContext) {
  if (!ctx.enabled.invoicing || !aiAccounting(ctx.user)) return {};
  return {
    receivable: aiYen((await invoices(db, ctx)).reduce((sum, r) => sum + (r.balance ?? 0n), 0n)),
  };
}
export const aiInvoices = aiTool({
  name: "list_invoices",
  title: "請求と入金",
  description: "発行日・取引先・未入金・期限超過で請求を絞ります。",
  area: "sales",
  allowed: (u, e) => e.invoicing && aiAccounting(u),
  input: z.strictObject({
    ...aiDates,
    partnerId: aiId.optional(),
    unpaid: z.boolean().optional(),
    overdue: z.boolean().optional(),
  }),
  async run(db, ctx, input) {
    const rows = (await invoices(db, ctx, input.partnerId)).filter(
      (r) =>
        (!input.from || r.issueDate >= input.from) &&
        (!input.to || r.issueDate <= input.to) &&
        (!input.unpaid || (r.balance ?? 0n) > 0n) &&
        (!input.overdue || r.overdue),
    );
    const items = rows.slice(0, 50).map((r) => ({
      id: r.id,
      number: r.number,
      partnerId: r.partnerId,
      partnerName: r.partnerName,
      issueDate: r.issueDate,
      dueDate: r.dueDate,
      status: r.status,
      overdue: r.overdue,
      total: aiYen(r.total),
      paid: aiYen(r.total - (r.balance ?? 0n)),
      balance: aiYen(r.balance ?? 0n),
    }));
    const total = rows.reduce((s, r) => s + r.total, 0n),
      balance = rows.reduce((s, r) => s + (r.balance ?? 0n), 0n);
    return aiList(
      ctx,
      "/sales/invoices",
      items,
      { total: aiYen(total), paid: aiYen(total - balance), balance: aiYen(balance) },
      rows.length,
    );
  },
});
