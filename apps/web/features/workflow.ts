import {
  canListAllWorkflowRequests,
  visibleWorkflowNotices,
  workflowApplications,
  queueOverdueWorkflowApprovals,
} from "@niho-finance/db";
import { currentUser } from "@/lib/authz";
import { notifications } from "./destinations";
import type { Feature, ApplicationRow } from "./types";

export const workflow: Feature = {
  routes: ["me/requests", "(app)/settings/request-forms"],
  notificationPaths: Object.values(notifications.workflow),
  nav: { selfService: [{ href: "/me/requests", label: "申請", enabled: true }] },
  async settings(db, features) {
    const user = await currentUser();
    if (
      !features.workflow ||
      user.state !== "registered" ||
      user.role !== "owner" ||
      user.payrollOnly
    )
      return { sections: [] };
    const count = await db.workflowForm.count({ where: { isActive: true } });
    return {
      sections: [
        {
          group: "payments",
          label: "申請の様式",
          href: "/settings/request-forms",
          summary: count + " 種類",
        },
      ],
    };
  },
  async applications(db, user) {
    const [data, all] = await Promise.all([
      workflowApplications(db, user),
      canListAllWorkflowRequests(db, user),
    ]);
    const item = (row: (typeof data.own)[number]): ApplicationRow => ({
      id: row.id,
      title: row.title,
      kind: row.formName,
      date: row.submittedAt ?? row.updatedAt,
      updatedAt: row.updatedAt,
      label: row.statusLabel,
      href: "/me/requests/" + row.id,
      total: row.amount,
      detail: null,
      applicant: row.applicant,
    });
    return {
      own: data.own.map(item),
      waiting: data.waiting.map(item),
      starts: data.starts,
      list: all ? { label: "稟議・届出の一覧", href: "/me/requests?scope=all" } : null,
    };
  },
  noticeKind: (kind) => kind.startsWith("workflow_"),
  visibleNotices: visibleWorkflowNotices,
  notify: queueOverdueWorkflowApprovals,
};
