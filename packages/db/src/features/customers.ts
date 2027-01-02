// Requires features: customers
import { appendAuditLogs, type Db } from "../audit";
import { INITIAL_DEAL_STAGES } from "../customer-schemas";
import { active, openDeal, pending, visibleCustomer } from "../customers";
import { fromDbDate, toDbDate } from "../dates";
import { newId } from "../ids";
import { canHandleCustomers } from "../users";
import type { Tx } from "../transaction";
import type { Feature } from "./types";

async function initializeStages(tx: Tx, actor: string) {
  if (await tx.dealStage.count()) return;
  const stages = INITIAL_DEAL_STAGES.map((stage, position) => ({
    ...stage,
    id: newId(),
    position,
  }));
  await tx.dealStage.createMany({ data: stages });
  await appendAuditLogs(
    tx,
    stages.map(({ id, kind, position }) => ({
      actor,
      entity: "deal_stage",
      entityId: id,
      action: "deal_stage.create",
      after: { kind, position, changedFields: ["name", "kind", "position"] },
    })),
  );
}

async function enabled(db: Db) {
  return (
    await db.company.findFirst({
      orderBy: { createdAt: "asc" },
      select: { customersEnabled: true },
    })
  )?.customersEnabled;
}

import { aiCustomers } from "./ai-customers";
export const customers: Feature = {
  aiTools: aiCustomers,
  keys: ["customers"],
  calendarSources(_db, user, enabled) {
    return enabled.customers && canHandleCustomers(user) ? ["tasks"] : [];
  },
  async calendar(db, { user, from, to }) {
    const tasks = await db.customerTask.findMany({
      where: {
        ...pending,
        assigneeId: user.id,
        customer: visibleCustomer,
        dueOn: { gte: toDbDate(from), lte: toDbDate(to) },
      },
      select: { id: true, customerId: true, dueOn: true, customer: { select: { name: true } } },
    });
    return tasks.map((task) => ({
      uid: "customer-task-" + task.id,
      source: "tasks",
      title: "次の予定",
      name: task.customer.name,
      startsOn: fromDbDate(task.dueOn),
      endsOn: fromDbDate(task.dueOn),
      path: `/customers/${task.customerId}?task=${task.id}`,
    }));
  },
  async onCompanyCreated(tx, actor) {
    if (await enabled(tx)) await initializeStages(tx, actor);
  },
  async onSwitch(tx, { key, enabled, actor }) {
    if (key === "customers" && enabled) await initializeStages(tx, actor);
  },
  async openWork(db) {
    const [tasks, deals] = await Promise.all([
      db.customerTask.count({ where: { ...pending, customer: active } }),
      db.deal.count({ where: { ...openDeal, customer: active } }),
    ]);
    return { customers: tasks + deals };
  },
  async backupDenial(db, user) {
    if (canHandleCustomers(user) || !(await db.customer.findFirst({ select: { id: true } })))
      return null;
    return "全データの控えには顧客を扱う権限が必要です";
  },
  async *actions(db, today, options) {
    const id = options.customerActorId;
    if (!id || !(await enabled(db))) return;
    const user = await db.user.findFirst({
      where: { id, isActive: true, role: { in: ["owner", "accountant"] } },
      select: { role: true, customerAccess: true },
    });
    if (!user || !canHandleCustomers(user)) return;
    const tasks = await db.customerTask.findMany({
      where: {
        ...pending,
        assigneeId: id,
        dueOn: { lte: toDbDate(today) },
        customer: active,
      },
      include: { customer: { select: { name: true } } },
    });
    yield tasks.map((task) => {
      const dueDate = fromDbDate(task.dueOn);
      return {
        key: "customer_task:" + task.id,
        kind: "deadline",
        category: "deadline",
        title: "次の予定",
        detail: task.content,
        partner: task.customer.name,
        date: dueDate,
        dueDate,
        status: dueDate < today ? "期限超過" : "今日",
        label: "予定を開く",
        href: `/customers/${task.customerId}?task=${task.id}`,
      };
    });
  },
};
