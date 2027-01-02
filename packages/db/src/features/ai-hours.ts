import { z } from "zod";
import { aiDates, aiId, aiList, aiTool } from "../ai-tools";
import { readWorkHours } from "../hours-query";
import { canReviewHours, canWriteHours } from "../users";

export const aiHours = aiTool({
  name: "get_hours",
  title: "工数",
  description: "期間の工数を人と案件ごとに分で集計します。",
  area: "hours",
  allowed: (u, e) => e.hours && canWriteHours(u),
  input: z.strictObject({ ...aiDates, userId: aiId.optional(), dealId: aiId.optional() }),
  async run(db, ctx, input) {
    const review = canReviewHours(ctx.user);
    const from = input.from ?? ctx.today.slice(0, 7) + "-01",
      to = input.to ?? ctx.today;
    const rows = await readWorkHours(db, {
      from,
      to,
      userId: review ? input.userId : ctx.user.id,
      dealIds: input.dealId ? [input.dealId] : [],
    });
    const groups = new Map<
      string,
      { userId: string; name: string | null; dealId: string | null; minutes: number }
    >();
    for (const row of rows) {
      const key = JSON.stringify([row.user.id, row.deal?.id]);
      const group = groups.get(key) ?? {
        userId: row.user.id,
        name: row.user.name,
        dealId: row.deal?.id ?? null,
        minutes: 0,
      };
      group.minutes += row.minutes;
      groups.set(key, group);
    }
    return aiList(ctx, review ? "/customers/hours" : "/me/hours", [...groups.values()], {
      from,
      to,
      minutes: rows.reduce((s, r) => s + r.minutes, 0),
    });
  },
});
