import type { Feature } from "./types";
import { aiUnavailable } from "../ai-config";
import { SettingsError } from "../errors";
import { z } from "zod";
import { aiList, aiTool, aiSelf } from "../ai-tools";
import { features } from "./index";

export const ai: Feature = {
  aiTools: [
    aiTool({
      name: "list_my_requests",
      title: "自分の申請",
      description: "経費・休暇・勤怠修正・稟議の状態を確認します。",
      area: "requests",
      allowed: (u, e) =>
        aiSelf(u) && (e.expenseRequests || e.paidLeave || e.attendance || e.workflow),
      input: z.strictObject({}),
      async run(db, ctx) {
        const lists = await Promise.all(
          features.flatMap((f) => (f.aiRequests ? [f.aiRequests(db, ctx)] : [])),
        );
        return aiList(
          ctx,
          "/me",
          lists.flatMap((l) => l.items),
          undefined,
          lists.reduce((sum, l) => sum + l.count, 0),
        );
      },
    }),
  ],
  keys: ["ai"],
  async onSwitch(tx, { key, enabled, actor }) {
    if (key !== "ai" || !enabled) return;
    const reason = aiUnavailable();
    if (reason) throw new SettingsError(reason);
    if (!(await tx.user.count({ where: { aiAccess: true } })))
      await tx.user.updateMany({
        where: { email: actor, role: "owner", isActive: true },
        data: { aiAccess: true },
      });
  },
};
