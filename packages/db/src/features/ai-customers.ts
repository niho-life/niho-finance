import { z } from "zod";
import {
  aiId,
  aiList,
  aiMissing,
  aiSearch,
  aiTool,
  aiUrl,
  aiYen,
  type AiContext,
  type AiUser,
} from "../ai-tools";
import { getCustomer, listCustomers, visibleCustomer } from "../customers";
import { listCustomerHistory } from "../customer-records";
import { listDeals } from "../deals";
import { fromDbDateOrNull, todayInJapan } from "../dates";
import { canHandleCustomers } from "../users";

const allowed = (u: AiUser, e: AiContext["enabled"]) => e.customers && canHandleCustomers(u);
const deal = (d: {
  id: string;
  amount: bigint | null;
  assignee: { id: string; name: string | null } | null;
}) => ({
  id: d.id,
  amount: d.amount === null ? null : aiYen(d.amount),
  assigneeId: d.assignee?.id ?? null,
  assignee: d.assignee?.name ?? null,
});
export const aiCustomers = [
  aiTool({
    name: "search_customers",
    title: "顧客検索",
    description: "名前で顧客を探し、次の予定と進行中の案件を確認します。",
    area: "customers",
    allowed,
    input: z.strictObject({ q: aiSearch }),
    async run(db, ctx, { q }) {
      const { rows, total } = await listCustomers(db, { q, nameOnly: true });
      return aiList(
        ctx,
        "/customers",
        rows.map((r) => ({
          id: r.id,
          name: r.name,
          kind: r.kind,
          nextDate: fromDbDateOrNull(r.nextTask?.dueOn ?? null),
          deals: r.count,
          amount: aiYen(r.totalAmount),
        })),
        undefined,
        total,
      );
    },
  }),
  aiTool({
    name: "get_customer",
    title: "顧客の記録",
    description: "顧客のメモ、案件、次の予定、最近のやり取りを読みます。",
    area: "customers",
    allowed,
    input: z.strictObject({ id: aiId }),
    async run(db, ctx, { id }) {
      const customer = await getCustomer(db, id, true);
      if (!customer) return aiMissing();
      const [history, count, imported] = await Promise.all([
        listCustomerHistory(db, id, { kind: "record", manualOnly: true }),
        db.customerRecord.count({
          where: { customerId: id, customer: visibleCustomer, deletedAt: null, importId: null },
        }),
        db.customerImportFill.findFirst({ where: { customerId: id }, select: { id: true } }),
      ]);
      const records = history.rows.flatMap((r) =>
        r.kind === "record"
          ? [
              {
                id: r.id,
                date: todayInJapan(r.at),
                kind: r.row.kind,
                text: { content: r.row.content },
              },
            ]
          : [],
      );
      const deals = customer.deals.slice(0, 50).map((d) => ({ ...deal(d), stage: d.stage.name }));
      const item = {
        id: customer.id,
        name: customer.name,
        kind: customer.kind,
        nextDate: fromDbDateOrNull(customer.tasks[0]?.dueOn ?? null),
        deals,
        records,
        text: { memo: customer.importId || imported ? null : customer.memo },
      };
      while (
        records.length &&
        (deals.length + records.length > 50 || JSON.stringify(item).length > 99000)
      )
        records.pop();
      const more = count > records.length || customer.deals.length > deals.length;
      return {
        item,
        count,
        more,
        totals: { deals: customer.deals.length },
        url: aiUrl(ctx, "/customers/" + encodeURIComponent(id)),
        ...(more ? { message: "条件を足してください" } : {}),
      };
    },
  }),
  aiTool({
    name: "list_deals",
    title: "案件一覧",
    description: "案件の段階・金額・担当と次の予定を確認します。",
    area: "customers",
    allowed,
    input: z.strictObject({
      kind: z.enum(["open", "won", "lost"]).optional(),
      assigneeId: aiId.optional(),
    }),
    async run(db, ctx, input) {
      const stages = await listDeals(db, { ...input, visibleOnly: true });
      const items = stages.flatMap((s) =>
        s.deals.map((d) => ({
          ...deal(d),
          customerId: d.customerId,
          customer: d.customer.name,
          stage: s.stage.name,
          nextDate: fromDbDateOrNull(d.nextTask?.dueOn ?? null),
        })),
      );
      return aiList(
        ctx,
        "/customers/deals",
        items,
        { amount: aiYen(stages.reduce((sum, s) => sum + s.totalAmount, 0n)) },
        stages.reduce((sum, s) => sum + s.count, 0),
      );
    },
  }),
];
