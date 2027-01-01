import { daysBetween, isCalendarDate, type CalendarDate } from "@niho-finance/ledger";
import { ABSENCE_KINDS, ABSENCE_LABELS, type InsuranceAbsence } from "@niho-finance/payroll";
import { z } from "zod";
import { appendAuditLog, type Db } from "./audit";
import { fromDbDate, fromDbDateOrNull, todayInJapan, toDbDate } from "./dates";
import { SettingsError } from "./errors";
import { newId } from "./ids";
import type { EmploymentAbsence } from "./prisma";
import { optionalDate, requiredDate } from "./schema-fields";
import { lockSettings, runInTransaction, type Tx } from "./transaction";

function toPeriod(row: EmploymentAbsence): InsuranceAbsence {
  return {
    kind: row.kind,
    from: fromDbDate(row.startsOn),
    through: fromDbDate(row.endedOn ?? row.plannedThrough),
    workedOn: row.workedOn.filter(isCalendarDate),
  };
}

export async function absencesByEmployee(db: Db, ids: readonly string[]) {
  const result = new Map<string, InsuranceAbsence[]>();
  if (!ids.length) return result;
  const rows = await db.employmentAbsence.findMany({ where: { employeeId: { in: [...ids] } } });
  for (const row of rows) {
    const periods = result.get(row.employeeId) ?? [];
    periods.push(toPeriod(row));
    result.set(row.employeeId, periods);
  }
  return result;
}

export async function listEmployeeAbsences(db: Db, employeeId: string) {
  const rows = await db.employmentAbsence.findMany({
    where: { employeeId },
    orderBy: [{ startsOn: "desc" }, { id: "asc" }],
  });
  return rows.map((row) => ({
    id: row.id,
    ...toPeriod(row),
    plannedThrough: fromDbDate(row.plannedThrough),
    endedOn: fromDbDateOrNull(row.endedOn),
    birthOn: fromDbDateOrNull(row.birthOn),
    birthDueOn: fromDbDateOrNull(row.birthDueOn),
  }));
}

const schema = z.object({
  kind: z.enum(ABSENCE_KINDS),
  startsOn: requiredDate("開始日"),
  plannedThrough: requiredDate("終了予定日"),
  endedOn: optionalDate("実際の終了日"),
  birthDueOn: optionalDate("出産予定日"),
  birthOn: optionalDate("出産日"),
  workedOn: z.string().max(340).default(""),
  revisionDueOn: optionalDate("報酬月額変更届の期限"),
});

export interface StaffReminder {
  key: string;
  title: string;
  date: CalendarDate;
}

export async function syncStaffReminders(
  tx: Tx,
  prefix: string,
  desired: readonly StaffReminder[],
  actor: string,
) {
  const existing = await tx.calendarItem.findMany({
    where: { fiscalYearId: null, ruleKey: { startsWith: prefix } },
  });
  const byKey = new Map(existing.map((row) => [row.ruleKey, row]));
  for (const slot of desired) {
    const prior = byKey.get(slot.key);
    byKey.delete(slot.key);
    if (
      prior?.completedAt ||
      (prior?.title === slot.title && fromDbDate(prior.dueDate) === slot.date)
    )
      continue;
    const data = { title: slot.title, dueDate: toDbDate(slot.date) };
    const row = prior
      ? await tx.calendarItem.update({ where: { id: prior.id }, data })
      : await tx.calendarItem.create({
          data: { ...data, id: newId(), ruleKey: slot.key, kind: "filing" },
        });
    await appendAuditLog(tx, {
      actor,
      action: prior ? "calendar_item.update" : "calendar_item.create",
      entity: "calendar_item",
      entityId: row.id,
      after: { ruleKey: slot.key },
    });
  }
  for (const row of byKey.values()) {
    if (row.completedAt) continue;
    // Generated reminders follow their source, independently of the audited payroll record.
    await tx.calendarItem.delete({ where: { id: row.id } });
    await appendAuditLog(tx, {
      actor,
      action: "calendar_item.remove",
      entity: "calendar_item",
      entityId: row.id,
      before: { ruleKey: row.ruleKey },
    });
  }
}

export async function saveEmployeeAbsence(
  db: Db,
  employeeId: string,
  id: string | null,
  raw: unknown,
  actor: string,
) {
  const values = schema.parse(raw);
  const { kind, startsOn, plannedThrough, endedOn, birthDueOn, birthOn, revisionDueOn } = values;
  const through = endedOn ?? plannedThrough;
  if (plannedThrough < startsOn || through < startsOn)
    throw new SettingsError("終了日は開始日以後にしてください");
  if (endedOn && endedOn > todayInJapan())
    throw new SettingsError("実際の終了日は今日以前にしてください");
  if (kind !== "maternity" && (birthDueOn || birthOn))
    throw new SettingsError("出産日は産前産後休業に入力してください");
  const workedOn = [...new Set(values.workedOn.split(/[\s,、]+/).filter(Boolean))];
  if (
    workedOn.some((date) => !isCalendarDate(date) || date < startsOn || date > through) ||
    (workedOn.length > 0 && kind !== "childcare")
  )
    throw new SettingsError("休業期間内の育児休業の就業日を入力してください");
  if (
    revisionDueOn &&
    (kind === "caregiving" || !endedOn || daysBetween(endedOn, revisionDueOn) < 60)
  )
    throw new SettingsError("報酬月額の確認後に変更届の期限を記録してください");
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    const employee = await tx.employee.findUnique({
      where: { payrollReady: true, id: employeeId },
    });
    if (!employee || (employee.kind !== "employee" && kind !== "maternity"))
      throw new SettingsError("休業を記録できる人を選んでください");
    if (
      (employee.hiredOn && startsOn < fromDbDate(employee.hiredOn)) ||
      (employee.leftOn && through > fromDbDate(employee.leftOn))
    )
      throw new SettingsError("在職期間内の休業を入力してください");
    const existing = id
      ? await tx.employmentAbsence.findFirst({ where: { employeeId, id } })
      : null;
    if (id && !existing) throw new SettingsError("休業を選び直してください");
    const others = await tx.employmentAbsence.findMany({
      where: { employeeId, ...(id ? { id: { not: id } } : {}) },
    });
    if (
      others.some((row) => {
        const previous = toPeriod(row);
        return startsOn <= previous.through && previous.from <= through;
      })
    )
      throw new SettingsError("同じ期間に別の休業があります");
    if (existing && (existing.kind !== kind || fromDbDate(existing.startsOn) !== startsOn))
      throw new SettingsError("登録済みの休業の種類と開始日は変更できません");

    const data = {
      employeeId,
      kind,
      startsOn: toDbDate(startsOn),
      plannedThrough: toDbDate(plannedThrough),
      endedOn: endedOn ? toDbDate(endedOn) : null,
      birthDueOn: birthDueOn ? toDbDate(birthDueOn) : null,
      birthOn: birthOn ? toDbDate(birthOn) : null,
      workedOn,
    };
    const saved = existing
      ? await tx.employmentAbsence.update({ where: { id: existing.id }, data })
      : await tx.employmentAbsence.create({ data: { ...data, id: newId() } });
    await appendAuditLog(tx, {
      actor,
      action: existing ? "employment_absence.update" : "employment_absence.create",
      entity: "employment_absence",
      entityId: saved.id,
      after: { employeeId },
    });

    const prefix = `payroll.absence.${saved.id}.`;
    const slots: StaffReminder[] = [];
    const label = ABSENCE_LABELS[kind];
    if (kind !== "caregiving" && employee.socialInsured) {
      slots.push({ key: prefix + "start", title: `${label}取得者申出書`, date: startsOn });
      const changed = endedOn && endedOn < plannedThrough;
      const birthChanged = kind === "maternity" && birthOn && birthDueOn && birthOn !== birthDueOn;
      if (changed || birthChanged)
        slots.push({
          key: prefix + "end",
          title: `${label}${kind === "maternity" ? "変更・" : ""}終了届`,
          date: (changed ? endedOn : birthOn) ?? through,
        });
      if (revisionDueOn)
        slots.push({
          key: prefix + "revision",
          title: `${label}終了時報酬月額変更届`,
          date: revisionDueOn,
        });
    }
    await syncStaffReminders(tx, prefix, slots, actor);
    return saved.id;
  });
}

export async function absenceRevisionReminder(db: Db, id: string) {
  return db.calendarItem.findFirst({
    where: { fiscalYearId: null, ruleKey: `payroll.absence.${id}.revision` },
    select: { dueDate: true },
  });
}
