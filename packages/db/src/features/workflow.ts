// Requires features: workflow
import { todayInJapan } from "../dates";
import { eligibleUser } from "../workflow-forms";
import { workflowVisibility } from "../workflow-requests";
import type { Feature } from "./types";

import { aiWorkflow } from "./ai-requests";
export const workflow: Feature = {
  aiRequests: aiWorkflow,
  keys: ["workflow"],
  async openWork(db) {
    return {
      workflow: await db.workflowRequest.count({
        where: { status: { in: ["pending", "returned"] } },
      }),
    };
  },
  async backupDenial(db, user) {
    if (user.role === "owner") return null;
    return (await db.workflowRequest.count({ where: { accountantVisible: false } }))
      ? "全データの控えには、稟議・届出をすべて見られる権限が必要です"
      : null;
  },
  async *actions(db, today, options) {
    const id = options.expenseApprovalActorId;
    if (!id) return;
    const user = await db.user.findFirst({
      where: { id, ...eligibleUser() },
      select: { id: true, email: true, role: true },
    });
    if (!user) return;
    const rows = await db.workflowRequest.findMany({
      where: {
        AND: [
          await workflowVisibility(db, user),
          {
            status: "pending",
            steps: {
              some: { status: "pending", ...(user.role === "owner" ? {} : { approverId: id }) },
            },
          },
        ],
      },
      select: {
        id: true,
        submittedAt: true,
        snapshot: true,
        steps: { where: { status: "pending" }, select: { approverId: true } },
      },
    });
    const valid = new Set(
      (
        await db.user.findMany({
          where: {
            ...eligibleUser(),
            id: {
              in: rows.flatMap((row) =>
                row.steps.flatMap((step) => (step.approverId ? [step.approverId] : [])),
              ),
            },
          },
          select: { id: true },
        })
      ).map((u) => u.id),
    );
    yield rows.flatMap((row) => {
      const approver = row.steps[0]?.approverId;
      const absent = !approver || !valid.has(approver);
      if (approver !== id && !absent) return [];
      const title = (row.snapshot as { name: string }).name;
      return [
        {
          key: "workflow:" + row.id,
          category: "payment" as const,
          kind: absent ? ("problem" as const) : ("waiting" as const),
          date: row.submittedAt ? todayInJapan(row.submittedAt) : today,
          title: absent ? "承認者が不在の申請" : title,
          status: absent ? "承認者が不在の申請" : title + "の承認待ち",
          label: "申請を確認",
          href: "/me/requests/" + row.id + "?from=actions",
        },
      ];
    });
  },
};
