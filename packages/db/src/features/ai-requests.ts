import { listWorkflowRequests } from "../workflow-requests";
import { todayInJapan } from "../dates";
import type { AiContext } from "../ai-tools";
import type { Db } from "../audit";

export async function aiWorkflow(db: Db, ctx: AiContext) {
  if (!ctx.enabled.workflow) return { items: [], count: 0 };
  const { rows, total } = await listWorkflowRequests(db, ctx.user, { scope: "own" });
  return {
    items: rows.map((r) => ({
      kind: "workflow",
      id: r.id,
      status: r.status,
      date: todayInJapan(r.updatedAt),
    })),
    count: total,
  };
}
