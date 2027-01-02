// Requires features: hours
import { appendAuditLogs, type Db } from "../audit";
import { newId } from "../ids";
import { dealLabour, hoursCompany, saveDealHoursForm } from "../hours";
import { missingHours } from "../hours-query";
import { canReviewHours, canWriteHours, resolveUserAccess } from "../users";
import type { Tx } from "../transaction";
import type { Feature } from "./types";

async function initialize(tx: Tx, actor: string) {
  if (await tx.workCategory.count()) return;
  const data = ["営業", "会議", "事務", "その他"].map((name, position) => ({
    id: newId(),
    name,
    position,
  }));
  await tx.workCategory.createMany({ data });
  await appendAuditLogs(
    tx,
    data.map((row) => ({
      actor,
      entity: "work_category",
      entityId: row.id,
      action: "work_category.create",
      after: row,
    })),
  );
}
async function enabled(db: Db) {
  const c = await hoursCompany(db);
  return c?.customersEnabled && c.hoursEnabled;
}
import { aiHours } from "./ai-hours";
export const hours: Feature = {
  aiTools: [aiHours],
  keys: ["hours"],
  async customerEraseCounts(db, { dealIds }) {
    return { hours: await db.workHour.count({ where: { dealId: { in: dealIds } } }) };
  },
  async onCustomerErase(tx, { dealIds }) {
    await tx.$executeRaw`UPDATE work_hour_day d SET revision = d.revision + 1
      FROM (SELECT DISTINCT user_id, work_date FROM work_hour
        WHERE deal_id = ANY(${dealIds}::text[]) AND note IS NOT NULL) w
      WHERE w.user_id = d.user_id AND w.work_date = d.work_date`;
    await tx.workHour.updateMany({ where: { dealId: { in: dealIds } }, data: { note: null } });
  },
  dealLabour,
  saveDealHours: saveDealHoursForm,
  async onCompanyCreated(tx, actor) {
    if (await enabled(tx)) await initialize(tx, actor);
  },
  async onSwitch(tx, { key, enabled, actor }) {
    if (key === "hours" && enabled) await initialize(tx, actor);
  },
  async backupDenial(db, user) {
    if (canReviewHours(user)) return null;
    if (
      (await enabled(db)) ||
      (await db.workHour.count()) ||
      (await db.hourRate.count()) ||
      (await db.dealHours.count()) ||
      (await db.workCategory.count()) ||
      (await db.workHourDay.count())
    )
      return "全データの控えには全員の工数を見る権限が必要です";
    return null;
  },
  async *actions(db, today, options) {
    const id = options.expenseApprovalActorId;
    if (
      !id ||
      !(await enabled(db)) ||
      !(options.commentRole === "owner" || options.commentRole === "accountant")
    )
      return;
    const user = await db.user.findUnique({ where: { id }, select: { email: true } });
    if (!user) return;
    const access = await resolveUserAccess(db, user.email);
    if (
      access.state !== "registered" ||
      !canWriteHours({ ...access.user, payrollOnly: access.payrollOnly })
    )
      return;
    const dates = await missingHours(db, id, access.user.employeeId, today);
    if (dates.length)
      yield [
        {
          key: "hours:missing",
          category: "record",
          kind: "problem",
          date: dates[0]!,
          title: "工数が未入力の日",
          status: dates.length + " 日",
          label: "工数を記録",
          href: "/me/hours?date=" + dates[0],
        },
      ];
  },
};
