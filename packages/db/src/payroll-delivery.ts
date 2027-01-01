import type { CalendarDate } from "@niho-finance/ledger";
import { shiftYearMonth, yearMonthLabel, yearMonthOf } from "@niho-finance/payroll";
import { z } from "zod";
import type { ActionItem } from "./action-center";
import { appendAuditLog, type Db } from "./audit";
import { fromDbDate, todayInJapan } from "./dates";
import { SettingsError } from "./errors";
import { newId } from "./ids";
import type { ActorOptions } from "./journal";
import { queueNotification } from "./notifications";
import {
  invalidWithholdingRecipients,
  loadBonusPayslip,
  loadStatements,
  loadWithholdingSlip,
  toStoredBonusRun,
} from "./payroll-yearend";
import { getPayrollSettings } from "./payroll-settings-read";
import { loadPayslip, toStoredRun } from "./payroll";
import type { PayrollDeliveryKind, Prisma } from "./prisma";
import { idField, requiredDate } from "./schemas/fields";
import { lockSettings, runInTransaction } from "./transaction";

const recipientFields = {
  id: true,
  name: true,
  kind: true,
  leftOn: true,
  profile: { select: { electronicConsentAt: true } },
  user: { select: { id: true, role: true, isActive: true } },
} satisfies Prisma.EmployeeSelect;

type DeliveryEmployee = Prisma.EmployeeGetPayload<{ select: typeof recipientFields }>;

function withinDeliveryWindow(employee: { leftOn: Date | null }, paperOnly: boolean, at: Date) {
  const today = todayInJapan(at);
  const leftOn = employee.leftOn ? fromDbDate(employee.leftOn) : null;
  if (!leftOn || leftOn >= today) return true;
  return !paperOnly && yearMonthOf(today) <= shiftYearMonth(yearMonthOf(leftOn), 2);
}

function mayRead(employee: DeliveryEmployee, paperOnly: boolean, at: Date) {
  return Boolean(
    employee.user?.isActive &&
    employee.user.role !== "viewer" &&
    employee.profile?.electronicConsentAt &&
    withinDeliveryWindow(employee, paperOnly, at),
  );
}

async function entryPosted(db: Db, id: string) {
  return Boolean(
    await db.journalEntry.findFirst({ where: { id, status: "posted" }, select: { id: true } }),
  );
}

interface Source {
  title: string;
  date: CalendarDate;
  employeeIds: string[];
}

async function deliverySource(
  db: Db,
  kind: PayrollDeliveryKind,
  id: string,
): Promise<Source | null> {
  if (kind === "withholding") {
    if (!/^\d{4}$/.test(id)) return null;
    const year = Number(id);
    const [{ recipients }, invalid] = await Promise.all([
      loadStatements(db, year),
      invalidWithholdingRecipients(db, year),
    ]);
    return {
      title: `${year} 年分 源泉徴収票`,
      date: todayInJapan(),
      employeeIds: recipients
        .filter(({ employee, state }) => state !== "pending" && !invalid.has(employee.id))
        .map(({ employee }) => employee.id),
    };
  }
  if (kind === "monthly") {
    const row = await db.payrollRun.findUnique({ where: { id } });
    if (!row || !(await entryPosted(db, row.payEntryId))) return null;
    const run = toStoredRun(row);
    return {
      title: `${yearMonthLabel(run.payMonth)}の給与明細`,
      date: run.paymentDate,
      employeeIds: run.items.map(({ employeeId }) => employeeId),
    };
  }
  const row = await db.payrollBonusRun.findUnique({ where: { id } });
  if (!row || !(await entryPosted(db, row.payEntryId))) return null;
  const run = toStoredBonusRun(row);
  return {
    title: `${yearMonthLabel(run.payMonth)} ${row.title}の明細`,
    date: run.paymentDate,
    employeeIds: run.items.map(({ employeeId }) => employeeId),
  };
}

export async function getPayrollDeliveryPlan(
  db: Db,
  kind: PayrollDeliveryKind,
  sourceId: string,
  now = new Date(),
  publishAt?: Date,
) {
  const source = await deliverySource(db, kind, sourceId);
  if (!source) return null;
  const plannedAt = `${source.date}T09:00`;
  const [employees, deliveries, settings] = await Promise.all([
    db.employee.findMany({
      where: { payrollReady: true, id: { in: source.employeeIds } },
      select: recipientFields,
      orderBy: { name: "asc" },
    }),
    db.payrollDelivery.findMany({ where: { kind, sourceId, revokedAt: null } }),
    getPayrollSettings(db),
  ]);
  const byEmployee = new Map(deliveries.map((row) => [row.employeeId, row]));
  const at =
    publishAt ?? new Date(Math.max(now.getTime(), new Date(`${plannedAt}+09:00`).getTime()));
  const recipients = employees.map((employee) => {
    const delivery = byEmployee.get(employee.id);
    return {
      employeeId: employee.id,
      name: employee.name,
      eligible: mayRead(employee, settings.retiredPaperOnly, at),
      electronic:
        delivery?.electronic === true && mayRead(employee, settings.retiredPaperOnly, now),
      id: delivery?.id ?? null,
      seenAt: delivery?.seenAt ?? null,
      handedAt: delivery?.handedAt ?? null,
      availableAt: delivery?.availableAt ?? null,
    };
  });
  return { plannedAt, title: source.title, recipients };
}

const sourceInput = z.object({
  kind: z.enum(["monthly", "bonus", "withholding"]),
  sourceId: idField("公開する支給"),
});
const publicationInput = sourceInput.extend({
  at: z.union([
    z.literal("now"),
    z.iso
      .datetime({ local: true })
      .refine((value) => !value.endsWith("Z"), "日本時間で入力してください"),
  ]),
});
const handoffInput = z.object({
  id: idField("給与明細"),
  handedOn: requiredDate("渡した日"),
});

export async function publishPayrollDelivery(
  db: Db,
  input: unknown,
  { actor }: ActorOptions,
  now = new Date(),
) {
  const { kind, sourceId, at } = publicationInput.parse(input);
  const availableAt = at === "now" ? now : new Date(`${at}+09:00`);
  if (availableAt < now)
    throw new SettingsError("これからの公開日時を選ぶか、今すぐ公開してください");
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    const plan = await getPayrollDeliveryPlan(tx, kind, sourceId, now, availableAt);
    if (!plan?.recipients.length) throw new SettingsError("交付できる資料がありません");
    for (const recipient of plan.recipients) {
      if (recipient.availableAt && recipient.availableAt <= now) continue;
      const where = {
        kind_sourceId_employeeId: { kind, sourceId, employeeId: recipient.employeeId },
      };
      const data = { title: plan.title, availableAt, electronic: recipient.eligible };
      await tx.payrollDelivery.upsert({
        where,
        create: { ...data, id: newId(), kind, sourceId, employeeId: recipient.employeeId },
        update: { ...data, revokedAt: null, seenAt: null, queuedAt: null },
      });
    }
    await appendAuditLog(tx, {
      actor,
      action: "payroll_delivery.publish",
      entity: "payroll_delivery",
      entityId: sourceId,
      after: { kind, availableAt: availableAt.toISOString() },
    });
  });
}

export async function revokePayrollDelivery(db: Db, input: unknown, { actor }: ActorOptions) {
  const { kind, sourceId } = sourceInput.parse(input);
  await runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    await tx.payrollDelivery.updateMany({
      where: { kind, sourceId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    await appendAuditLog(tx, {
      actor,
      action: "payroll_delivery.revoke",
      entity: "payroll_delivery",
      entityId: sourceId,
      after: { kind },
    });
  });
}

export async function setPayrollDeliveryConsent(
  db: Db,
  employeeId: string,
  value: boolean,
  { actor }: ActorOptions,
) {
  if (typeof value !== "boolean") throw new SettingsError("電子交付への同意を選んでください");
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    const employee = await tx.employee.findUnique({
      where: { payrollReady: true, id: employeeId },
      select: recipientFields,
    });
    if (!employee) throw new SettingsError("給与の情報が未登録です");
    const before = employee.profile?.electronicConsentAt ?? null;
    if (Boolean(before) === value) return;
    const electronicConsentAt = value ? new Date() : null;
    await tx.employeeProfile.upsert({
      where: { employeeId },
      create: {
        employeeId,
        electronicConsentAt,
        employmentType: employee.kind === "officer" ? "officer" : "permanent",
        checklist: {},
      },
      update: { electronicConsentAt },
    });
    await appendAuditLog(tx, {
      actor,
      action: "payroll_delivery.consent",
      entity: "employee_profile",
      entityId: employeeId,
      before: { electronicConsentAt: before?.toISOString() ?? null },
      after: { electronicConsentAt: electronicConsentAt?.toISOString() ?? null },
    });
  });
}

async function readOwnContext(db: Db, employeeId: string, now: Date) {
  const [employee, settings] = await Promise.all([
    db.employee.findUnique({
      where: { payrollReady: true, id: employeeId },
      select: recipientFields,
    }),
    getPayrollSettings(db),
  ]);
  if (!employee) throw new SettingsError("給与の情報が未登録です");
  const consentAt = employee.profile?.electronicConsentAt ?? null;
  return {
    consentAt,
    canRead: mayRead(employee, settings.retiredPaperOnly, now),
    withinWindow: withinDeliveryWindow(employee, settings.retiredPaperOnly, now),
  };
}

async function sourceStillAvailable(
  db: Db,
  row: { kind: PayrollDeliveryKind; sourceId: string; employeeId: string },
) {
  const { kind, sourceId, employeeId } = row;
  if (kind === "withholding") {
    const year = Number(sourceId);
    const data = await loadWithholdingSlip(db, year, employeeId);
    return data !== null && data.state !== "pending";
  }
  const run =
    kind === "monthly"
      ? await db.payrollRun.findUnique({ where: { id: sourceId }, select: { payEntryId: true } })
      : await db.payrollBonusRun.findUnique({
          where: { id: sourceId },
          select: { payEntryId: true },
        });
  return run !== null && (await entryPosted(db, run.payEntryId));
}

export async function listOwnPayrollDeliveries(db: Db, employeeId: string, now = new Date()) {
  const context = await readOwnContext(db, employeeId, now);
  const rows = context.canRead
    ? await db.payrollDelivery.findMany({
        where: { employeeId, electronic: true, revokedAt: null, availableAt: { lte: now } },
        orderBy: { availableAt: "desc" },
      })
    : [];
  const valid = await Promise.all(rows.map((row) => sourceStillAvailable(db, row)));
  return { ...context, rows: rows.filter((_row, i) => valid[i]) };
}

export async function loadOwnPayrollDelivery(
  db: Db,
  employeeId: string,
  id: string,
  now = new Date(),
) {
  const row = await db.payrollDelivery.findFirst({
    where: { id, employeeId, electronic: true, revokedAt: null },
  });
  if (!(await readOwnContext(db, employeeId, now)).canRead || !row) return null;
  if (row.availableAt > now) return { state: "scheduled" } as const;
  if (!(await sourceStillAvailable(db, row))) return null;
  if (row.kind === "monthly") {
    const slip = await loadPayslip(db, row.sourceId, employeeId);
    return slip ? ({ state: "ready", kind: row.kind, row, slip } as const) : null;
  }
  if (row.kind === "bonus") {
    const slip = await loadBonusPayslip(db, row.sourceId, employeeId);
    return slip ? ({ state: "ready", kind: row.kind, row, slip } as const) : null;
  }
  const slip = await loadWithholdingSlip(db, Number(row.sourceId), employeeId);
  return slip?.state && slip.state !== "pending"
    ? ({ state: "ready", kind: row.kind, row, slip } as const)
    : null;
}

export async function markPayrollDeliverySeen(
  db: Db,
  employeeId: string,
  id: string,
  { actor }: ActorOptions,
) {
  await runInTransaction(db, async (tx) => {
    const now = new Date();
    const result = await tx.payrollDelivery.updateMany({
      where: {
        id,
        employeeId,
        seenAt: null,
        revokedAt: null,
        electronic: true,
        availableAt: { lte: now },
      },
      data: { seenAt: now },
    });
    if (result.count)
      await appendAuditLog(tx, {
        actor,
        action: "payroll_delivery.seen",
        entity: "payroll_delivery",
        entityId: id,
      });
  });
}

export async function recordPayrollHandoff(db: Db, value: unknown, { actor }: ActorOptions) {
  const { id, handedOn } = handoffInput.parse(value);
  if (handedOn > todayInJapan()) throw new SettingsError("渡した日は今日以前にしてください");
  const handedAt = new Date(handedOn + "T00:00:00.000+09:00");
  await runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    const now = new Date();
    const delivery = await tx.payrollDelivery.findUnique({
      where: { id, employee: { payrollReady: true } },
      select: {
        electronic: true,
        availableAt: true,
        seenAt: true,
        handedAt: true,
        revokedAt: true,
        employee: { select: recipientFields },
      },
    });
    if (
      !delivery ||
      delivery.seenAt ||
      delivery.handedAt ||
      delivery.revokedAt ||
      delivery.availableAt > now
    )
      return;
    const settings = await getPayrollSettings(tx);
    if (delivery.electronic && mayRead(delivery.employee, settings.retiredPaperOnly, now)) return;
    const result = await tx.payrollDelivery.updateMany({
      where: {
        id,
        electronic: delivery.electronic,
        seenAt: null,
        handedAt: null,
        revokedAt: null,
        availableAt: { lte: now },
      },
      data: { handedAt },
    });
    if (result.count)
      await appendAuditLog(tx, {
        actor,
        action: "payroll_delivery.handoff",
        entity: "payroll_delivery",
        entityId: id,
        after: { handedAt: handedAt.toISOString(), handedOn },
      });
  });
}

export async function undoPayrollHandoff(db: Db, id: string, { actor }: ActorOptions) {
  await runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    const before = await tx.payrollDelivery.findFirst({
      where: { id, handedAt: { not: null }, revokedAt: null },
      select: { handedAt: true },
    });
    if (!before?.handedAt) return;
    const result = await tx.payrollDelivery.updateMany({
      where: {
        id,
        handedAt: before.handedAt,
        revokedAt: null,
      },
      data: { handedAt: null },
    });
    if (result.count)
      await appendAuditLog(tx, {
        actor,
        action: "payroll_delivery.handoff_undo",
        entity: "payroll_delivery",
        entityId: id,
        before: { handedAt: before.handedAt.toISOString() },
        after: { handedAt: null },
      });
  });
}

async function eligibleNotice(
  db: Db,
  id: string,
  now: Date,
  { recipientId, unread }: { recipientId?: string; unread?: boolean } = {},
) {
  const row = await db.payrollDelivery.findFirst({
    where: {
      id,
      electronic: true,
      revokedAt: null,
      availableAt: { lte: now },
      employee: { payrollReady: true },
      ...(unread ? { seenAt: null } : {}),
    },
    include: { employee: { select: recipientFields } },
  });
  const userId = row?.employee.user?.id;
  if (!row || !userId || (recipientId && userId !== recipientId)) return null;
  const settings = await getPayrollSettings(db);
  if (
    !mayRead(row.employee, settings.retiredPaperOnly, now) ||
    !(await sourceStillAvailable(db, row))
  )
    return null;
  return { userId, availableAt: row.availableAt };
}

export async function queueDuePayrollDeliveries(db: Db, now: Date) {
  await runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    const pending = await tx.payrollDelivery.findMany({
      where: { electronic: true, revokedAt: null, queuedAt: null, availableAt: { lte: now } },
      select: { id: true },
    });
    for (const { id } of pending) {
      const notice = await eligibleNotice(tx, id, now);
      if (notice)
        await queueNotification(tx, {
          recipientId: notice.userId,
          kind: "payroll_published",
          eventKey: `publication:${id}:${notice.availableAt.toISOString()}`,
          resourceId: id,
        });
      await tx.payrollDelivery.update({ where: { id }, data: { queuedAt: now } });
    }
  });
}

export async function activePayrollNoticeIds(
  db: Db,
  recipientId: string,
  ids: readonly (string | null)[],
  now: Date,
) {
  const resourceIds = [...new Set(ids.filter((id): id is string => id !== null))];
  const eligible = await Promise.all(
    resourceIds.map((id) => eligibleNotice(db, id, now, { recipientId })),
  );
  return resourceIds.filter((_id, i) => eligible[i] !== null);
}

export async function remindUnreadPayrollDeliveries(
  db: Db,
  input: unknown,
  { actor }: ActorOptions,
) {
  const { kind, sourceId } = sourceInput.parse(input);
  await runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    const now = new Date();
    const { recipients } = (await getPayrollDeliveryPlan(tx, kind, sourceId, now)) ?? {
      recipients: [],
    };
    for (const { id, availableAt, seenAt } of recipients) {
      if (!id || !availableAt || seenAt) continue;
      const notice = await eligibleNotice(tx, id, now, { unread: true });
      if (notice)
        await queueNotification(tx, {
          recipientId: notice.userId,
          kind: "payroll_published",
          eventKey: `reminder:${id}:${todayInJapan(now)}`,
          resourceId: id,
        });
    }
    await appendAuditLog(tx, {
      actor,
      action: "payroll_delivery.remind",
      entity: "payroll_delivery",
      entityId: sourceId,
      after: { kind },
    });
  });
}

export async function payrollDeliveryActionItems(db: Db): Promise<ActionItem[]> {
  const now = new Date();
  const [monthly, bonuses, rows, settings] = await Promise.all([
    db.payrollRun.findMany({
      where: { trackDelivery: true },
      select: { id: true, payEntryId: true, payMonth: true, paymentDate: true },
    }),
    db.payrollBonusRun.findMany({
      where: { trackDelivery: true },
      select: { id: true, payEntryId: true, title: true, paymentDate: true },
    }),
    db.payrollDelivery.findMany({
      where: { revokedAt: null, employee: { payrollReady: true } },
      include: { employee: { select: recipientFields } },
    }),
    getPayrollSettings(db),
  ]);
  const runs = [
    ...monthly.map((run) => ({
      ...run,
      kind: "monthly",
      title: `${yearMonthLabel(yearMonthOf(fromDbDate(run.paymentDate)))}の給与明細`,
      href: `/payroll/runs/${run.id}`,
    })),
    ...bonuses.map((run) => ({ ...run, kind: "bonus", href: `/payroll/bonus/${run.id}` })),
  ];
  const posted = new Set(
    (
      await db.journalEntry.findMany({
        where: { id: { in: runs.map(({ payEntryId }) => payEntryId) }, status: "posted" },
        select: { id: true },
      })
    ).map(({ id }) => id),
  );
  const items: ActionItem[] = [];
  for (const run of runs) {
    if (!posted.has(run.payEntryId)) continue;
    if (rows.some(({ kind, sourceId }) => kind === run.kind && sourceId === run.id)) continue;
    items.push({
      key: `payroll_delivery:${run.kind}:${run.id}`,
      category: "payment",
      kind: "problem",
      date: fromDbDate(run.paymentDate),
      title: run.title,
      status: "公開待ち",
      label: "公開する支給を開く",
      href: run.href,
    });
  }
  const paper = new Map<string, { count: number; title: string; date: CalendarDate }>();
  for (const row of rows) {
    if (row.handedAt || row.seenAt || row.availableAt > now) continue;
    if (row.electronic && mayRead(row.employee, settings.retiredPaperOnly, now)) continue;
    if (!(await sourceStillAvailable(db, row))) continue;
    const href =
      row.kind === "withholding"
        ? `/payroll/statements?year=${row.sourceId}`
        : `/payroll/${row.kind === "monthly" ? "runs" : "bonus"}/${row.sourceId}`;
    const group = paper.get(href);
    if (group) group.count += 1;
    else paper.set(href, { count: 1, title: row.title, date: todayInJapan(row.availableAt) });
  }
  for (const [href, { count, title, date }] of paper) {
    items.push({
      key: `payroll_paper:${href}`,
      category: "payment",
      kind: "problem",
      date,
      title,
      status: `PDF 交付待ち ${count} 人`,
      label: "渡す資料を開く",
      href,
    });
  }
  return items;
}
