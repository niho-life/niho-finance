import { displayDate, daysBetween, isCalendarDate, type CalendarDate } from "@niho-finance/ledger";
import {
  fiveDayPeriods,
  leaveDayMinutes,
  leaveAttendance,
  hourlyLimitExceeded,
  increasedLeaveShortages,
  leaveExpiry,
  paidDays,
  proposeLeave,
  openingStatutoryDays,
  statutoryLeave,
  type InsuranceAbsence,
  type AttendanceLeave,
} from "@niho-finance/payroll";
import { z } from "zod";
import { appendAuditLog, type Db } from "./audit";
import { fromDbDate, toDbDate, todayInJapan } from "./dates";
import { SettingsError } from "./errors";
import type { ExpenseReportActor as Actor } from "./actor-types";
import { holidayWorkdays } from "./leave-requests";
import { newId } from "./ids";
import { absencesByEmployee } from "./payroll-absences";
import {
  shortageMessage,
  reservedBalance,
  leaveLimit,
  leaveSchedule,
  assertNoNewShortage,
  leaveCompany,
  leaveRecords,
  leaveRecordsByEmployee,
  leaveSource,
} from "./paid-leave-records";
import { requiredText } from "./schema-fields";
import { lockSettings, runInTransaction, type Tx } from "./transaction";
import {
  assertMonthOpen,
  authorize,
  effectiveTerms,
  employeeSelect,
  enterWorkday,
  getDay,
  lockEmployee,
  settingsOf,
  valueOf,
  writeDay,
  individualHours,
  saveWorkSettings,
  type WorkSettings,
} from "./workdays";

async function writeAccess(tx: Tx, actor: Actor) {
  await authorize(tx, actor, "company");
  await lockSettings(tx, "company");
  return leaveCompany(tx);
}

async function overview(
  db: Db,
  today: CalendarDate,
  monthDay: string | null,
  employeeId?: string,
  includeAttendance = true,
) {
  const employees = await db.employee.findMany({
    where: { kind: "employee", id: employeeId },
    select: employeeSelect,
    orderBy: { name: "asc" },
  });
  const ids = employees.map((e) => e.id);
  const [records, settings, absences] = await Promise.all([
    leaveRecordsByEmployee(db, ids),
    settingsOf(db),
    includeAttendance ? absencesByEmployee(db, ids) : new Map<string, InsuranceAbsence[]>(),
  ]);
  const rows = await Promise.all(
    employees.map(async (employee) => {
      const { id, name, hiredOn, leftOn, isActive } = employee;
      const active =
        isActive &&
        (!leftOn || fromDbDate(leftOn) >= today) &&
        (!hiredOn || fromDbDate(hiredOn) <= today);
      const { grants, uses } = records.get(id)!;
      const periods = fiveDayPeriods(grants, uses, today);
      const terms = effectiveTerms(settings, employee.workTerms);
      const balance = reservedBalance(records.get(id)!, today, leaveDayMinutes(terms));
      const proposal =
        active && hiredOn
          ? proposeLeave({
              hiredOn: fromDbDate(hiredOn),
              today,
              monthDay,
              ...leaveSchedule(terms),
              granted: grants,
            })
          : null;
      const due = !!proposal && proposal.baseOn <= today && proposal.days > 0;
      const attendance =
        includeAttendance && due && proposal
          ? await attendanceRate(db, id, proposal.from, proposal.baseOn, absences.get(id) ?? [])
          : null;
      const urgent =
        active &&
        periods.some(
          (p) => p.remaining > 0 && p.through >= today && daysBetween(today, p.through) <= 90,
        );
      return {
        id,
        holidays:
          employeeId && includeAttendance && employee.workTerms?.recordsAttendance !== false
            ? await holidayWorkdays(db, employee, terms)
            : [],
        name,
        terms,
        individual: individualHours(employee.workTerms),
        recordsAttendance: employee.workTerms?.recordsAttendance ?? true,
        active,
        missingHire: !hiredOn,
        proposal,
        due,
        attendance,
        urgent,
        periods,
        ...balance,
        history: balance.history.filter((h) => !balance.pending.some((p) => p.date === h.date)),
        ...leaveLimit(employee, terms, monthDay, grants, today),
      };
    }),
  );
  return {
    rows: rows.sort((a, b) => Number(b.active) - Number(a.active)),
    settings,
    today,
    monthDay,
    waiting: rows.filter((r) => r.due).length,
    urgent: rows.filter((r) => r.urgent).length,
  };
}

async function attendanceRate(
  db: Db,
  employeeId: string,
  from: CalendarDate,
  until: CalendarDate,
  absences: InsuranceAbsence[],
) {
  const range = { gte: toDbDate(from), lt: toDbDate(until) };
  const [closed, credits] = await Promise.all([
    db.attendanceClosing.findMany({
      where: {
        employeeId,
        reopenedAt: null,
        startsOn: { lt: range.lt },
        endsOn: { gte: range.gte },
      },
      select: { days: true },
    }),
    db.attendanceDay.findMany({
      where: { employeeId, workDate: range, attendanceCredit: { not: null } },
      select: { workDate: true, attendanceCredit: true },
    }),
  ]);
  const flags = new Map(credits.map((c) => [fromDbDate(c.workDate), c.attendanceCredit]));
  const days = closed.flatMap((c) =>
    (
      c.days as {
        date: CalendarDate;
        type: string;
        workedMinutes: number;
        leaveMinutes?: number;
        leave: AttendanceLeave | null;
      }[]
    ).map((d) => {
      const credit = flags.get(d.date);
      const absence = absences.some(
        (a) => a.from <= d.date && a.through >= d.date && !a.workedOn.includes(d.date),
      );
      return {
        date: d.date,
        workday: d.type === "workday",
        present:
          d.workedMinutes > 0 ||
          (d.leaveMinutes ?? 0) > 0 ||
          paidDays(d.leave) > 0 ||
          absence ||
          credit === "injury",
        excluded:
          credit === "shutdown" || d.leave === "special_leave" || d.leave === "compensatory_leave",
      };
    }),
  );
  return leaveAttendance(from, until, days);
}

export async function loadPaidLeave(db: Db, actor: Actor, employeeId?: string) {
  await authorize(db, actor, "company_read");
  const company = await leaveCompany(db);
  const data = await overview(
    db,
    todayInJapan(),
    company.paidLeaveMonthDay,
    employeeId,
    company.attendanceEnabled,
  );
  const approved = await db.leaveRequest.findMany({
    where: {
      status: "approved",
      cancelOf: null,
      employeeId,
      ...(employeeId ? {} : { kind: { not: "paid" } }),
    },
    select: {
      id: true,
      employeeId: true,
      dates: true,
      kind: true,
      workOn: true,
      specialLeaveType: { select: { name: true } },
    },
    orderBy: { startsOn: "desc" },
  });
  const pending = await db.leaveRequest.count({ where: { status: "pending" } });
  return {
    ...data,
    rows: data.rows.map((row) => ({
      ...row,
      approved: approved
        .filter((r) => r.employeeId === row.id && r.kind === "paid")
        .map((r) => ({ id: r.id, dates: r.dates.map(fromDbDate) })),
      otherLeaves: approved
        .filter((r) => r.employeeId === row.id && r.kind !== "paid")
        .map((r) => ({
          id: r.id,
          dates: r.dates.map(fromDbDate),
          workOn: r.workOn && fromDbDate(r.workOn),
          name: r.specialLeaveType?.name ?? (r.kind === "swap" ? "振替" : "代休"),
        })),
    })),
    pending,
    attendanceEnabled: company.attendanceEnabled,
    hourlyLeaveEnabled: company.hourlyLeaveEnabled,
    specialTypes: await db.specialLeaveType.findMany({
      where: { companyId: company.id },
      orderBy: { name: "asc" },
    }),
  };
}

export async function paidLeaveWork(db: Db, today: CalendarDate) {
  const company = await db.company.findFirst({
    orderBy: { createdAt: "asc" },
    select: { paidLeaveEnabled: true, paidLeaveMonthDay: true },
  });
  if (!company?.paidLeaveEnabled) return { waiting: 0, urgent: 0 };
  return overview(db, today, company.paidLeaveMonthDay, undefined, false);
}

export function saveLeaveMonthDay(
  db: Db,
  actor: Actor,
  monthDay: string | null,
  hours?: Pick<WorkSettings, "workStartMinutes" | "workEndMinutes" | "breakMinutes" | "weekdays">,
  hourlyLeaveEnabled?: boolean,
  types: unknown[] = [],
) {
  return runInTransaction(db, async (tx) => {
    const company = await writeAccess(tx, actor);
    if (monthDay !== null && (typeof monthDay !== "string" || !isCalendarDate("2000-" + monthDay)))
      throw new SettingsError("付与日を確認してください");
    if (hours) {
      if (company.attendanceEnabled) throw new SettingsError("勤怠の設定を使用してください");
      await lockSettings(tx, "payroll");
      const { workStartMinutes, workEndMinutes, breakMinutes, weekdays } = hours;
      await saveWorkSettings(
        tx,
        { ...(await settingsOf(tx)), workStartMinutes, workEndMinutes, breakMinutes, weekdays },
        actor,
      );
    }
    const enabled = z.boolean().parse(hourlyLeaveEnabled ?? company.hourlyLeaveEnabled);
    if (
      !enabled &&
      (await tx.leaveRequest.findFirst({
        where: { unit: "hour", status: "pending", cancelOf: null },
      }))
    )
      throw new SettingsError("時間単位の申請を確認してください");
    const sized: { id: string; dayMinutes: number }[] = [];
    if (enabled && !company.hourlyLeaveEnabled) {
      const settings = await settingsOf(tx);
      const employees = await tx.employee.findMany({
        where: { kind: "employee" },
        select: employeeSelect,
      });
      for (const employee of employees) {
        const dayMinutes = leaveDayMinutes(effectiveTerms(settings, employee.workTerms));
        const updated = await tx.leaveGrant.updateManyAndReturn({
          where: { employeeId: employee.id, dayMinutes: null },
          data: { dayMinutes },
          select: { id: true },
        });
        sized.push(...updated.map(({ id }) => ({ id, dayMinutes })));
      }
    }
    for (const input of types) {
      const { id, ...data } = z
        .object({
          id: z.string().min(1).optional(),
          name: requiredText("名称", 40),
          paid: z.boolean(),
          annualLimit: z.number().int().min(1).max(366).nullable(),
          active: z.boolean().default(true),
        })
        .parse(input);
      const before = id
        ? await tx.specialLeaveType.findFirstOrThrow({ where: { id, companyId: company.id } })
        : null;
      if (
        before &&
        before.paid === data.paid &&
        before.annualLimit === data.annualLimit &&
        before.active === data.active &&
        before.name === data.name
      )
        continue;
      if (
        before &&
        before.paid !== data.paid &&
        (await tx.specialLeaveType.findFirst({
          where: {
            id,
            OR: [{ days: { some: {} } }, { requests: { some: { status: "pending" } } }],
          },
        }))
      )
        throw new SettingsError(
          before.name + " は取得か申請があるため、有給・無給を変更できません",
        );
      const after = before
        ? await tx.specialLeaveType.update({ where: { id: before.id }, data })
        : await tx.specialLeaveType.create({
            data: { ...data, id: newId(), companyId: company.id },
          });
      await appendAuditLog(tx, {
        actor: actor.email,
        entity: "special_leave_type",
        entityId: after.id,
        action: "special_leave_type.save",
        before,
        after,
      });
    }
    await tx.company.update({
      where: { id: company.id },
      data: { paidLeaveMonthDay: monthDay, hourlyLeaveEnabled: enabled },
    });
    await appendAuditLog(tx, {
      actor: actor.email,
      entity: "company",
      entityId: company.id,
      action: "company.paid_leave",
      before: {
        monthDay: company.paidLeaveMonthDay,
        hourlyLeaveEnabled: company.hourlyLeaveEnabled,
      },
      after: {
        monthDay,
        hourlyLeaveEnabled: enabled,
        ...(sized.length ? { grants: sized } : {}),
      },
    });
  });
}

const half = z.number().min(0).max(366).multipleOf(0.5);
const date = z.iso.date().transform((d) => d as CalendarDate);
const grantSchema = z.object({
  employeeId: z.string().min(1),
  baseOn: date,
  expiresOn: date.optional(),
  days: half,
  statutoryDays: half.max(20).nullable().default(null),
  source: leaveSource,
  openingUsed: half.default(0),
  memo: z.string().trim().max(500).optional(),
  advance: z.boolean().default(false),
  annualDays: z.number().int().min(48).max(366).optional(),
});

export function registerLeaveGrants(db: Db, actor: Actor, input: unknown) {
  return runInTransaction(db, async (tx) => {
    const company = await writeAccess(tx, actor);
    const grants = z.array(grantSchema).min(1).parse(input);
    const today = todayInJapan();
    if (grants.some((g) => !g.days && g.source !== "statutory"))
      throw new SettingsError("付与日数を確認してください");
    const ids = [...new Set(grants.map((g) => g.employeeId))].sort();
    for (const employeeId of ids) {
      const employee = await lockEmployee(tx, employeeId);
      if (employee.kind !== "employee") throw new SettingsError("従業員を確認してください");
      const existing = await tx.leaveGrant.findMany({
        where: { employeeId, cancelledAt: null },
        select: { source: true, baseOn: true },
      });
      const entries = grants
        .filter((g) => g.employeeId === employeeId)
        .sort((a, b) => a.baseOn.localeCompare(b.baseOn));
      const opening = entries.filter((g) => g.source === "opening");
      if (opening.length === 2 && opening[0]!.openingUsed > 0)
        throw new SettingsError("取得日数は今の基準日に入力してください");
      if (opening.length + existing.filter((g) => g.source === "opening").length > 2)
        throw new SettingsError("導入時の残日数は 1 人 2 行までです");
      const dates = new Set(existing.map((g) => fromDbDate(g.baseOn)));
      for (const entry of entries) {
        const { baseOn, source, days, openingUsed, advance, annualDays, memo } = entry;
        if (dates.has(baseOn)) throw new SettingsError("同じ基準日の付与があります");
        dates.add(baseOn);
        const expiresOn = entry.expiresOn ?? leaveExpiry(baseOn);
        if (
          baseOn > today ||
          expiresOn < leaveExpiry(baseOn) ||
          openingUsed > days ||
          (source !== "opening" && openingUsed)
        )
          throw new SettingsError("基準日・期限・取得日数を確認してください");
        let statutoryDays = entry.statutoryDays;
        if (source === "opening") {
          const hiredOn = employee.hiredOn && fromDbDate(employee.hiredOn);
          if (hiredOn && baseOn < hiredOn)
            throw new SettingsError(
              `${employee.name}（入社日 ${displayDate(hiredOn)}）: 基準日を確認してください`,
            );
          statutoryDays = hiredOn
            ? openingStatutoryDays(
                {
                  hiredOn,
                  monthDay: company.paidLeaveMonthDay,
                  ...leaveSchedule(effectiveTerms(await settingsOf(tx), employee.workTerms)),
                  granted: (await leaveRecords(tx, employeeId)).grants.filter(
                    (g) => g.baseOn < baseOn,
                  ),
                },
                baseOn,
                days,
              )
            : null;
        }
        if (source !== "opening") {
          const row = (
            await overview(
              tx,
              today,
              company.paidLeaveMonthDay,
              employeeId,
              company.attendanceEnabled,
            )
          ).rows[0];
          const p = row?.due && row.proposal?.baseOn === baseOn ? row.proposal : null;
          if (source === "statutory") {
            if (!p) throw new SettingsError("付与日が変わりました。もう一度確認してください");
            statutoryDays = statutoryLeave(p.round, p.weekdays, p.weeklyMinutes, annualDays);
            if (statutoryDays !== entry.statutoryDays)
              throw new SettingsError("法定日数が変わりました。もう一度確認してください");
          }
          if (p) {
            // Any grant on the base day settles the round, so a short one would go unnoticed.
            const required = (source === "statutory" ? statutoryDays! : p.days) - p.granted;
            const rate = row!.attendance?.complete ? row!.attendance.rate : null;
            const exempt = source === "statutory" && (rate === null ? !days : rate < 80);
            if (days < required && !exempt)
              throw new SettingsError(
                employee.name + " の付与日数は法定の " + required + " 日以上にしてください",
              );
            if (source === "statutory" && days < required)
              statutoryDays = Math.min(statutoryDays!, p.granted + days);
          }
        }
        if (advance && (source !== "manual" || !statutoryDays || statutoryDays >= 10))
          throw new SettingsError("前倒しの法定日数を確認してください");
        const saved = await tx.leaveGrant.create({
          data: {
            id: newId(),
            employeeId,
            baseOn: toDbDate(baseOn),
            dayMinutes: leaveDayMinutes(effectiveTerms(await settingsOf(tx), employee.workTerms)),
            expiresOn: toDbDate(expiresOn),
            days,
            source,
            statutoryDays,
            openingUsed,
            advance,
            memo: memo || null,
            createdBy: actor.id,
          },
        });
        await appendAuditLog(tx, {
          actor: actor.email,
          entity: "leave_grant",
          entityId: saved.id,
          action: "leave_grant.create",
          after: saved,
        });
      }
    }
  });
}

export function cancelLeaveGrant(db: Db, actor: Actor, id: string, reason: string) {
  return runInTransaction(db, async (tx) => {
    await writeAccess(tx, actor);
    const { employeeId } = await tx.leaveGrant.findUniqueOrThrow({
      where: { id },
      select: { employeeId: true },
    });
    const employee = await lockEmployee(tx, employeeId);
    const records = await leaveRecords(tx, employeeId);
    const { grants } = records;
    const before = grants.find((g) => g.id === id);
    if (!before) throw new SettingsError("付与は取消済みです");
    const today = todayInJapan();
    const dayMinutes = leaveDayMinutes(effectiveTerms(await settingsOf(tx), employee.workTerms));
    const kept = grants.filter((g) => g.id !== id);
    assertNoNewShortage(
      reservedBalance(records, today, dayMinutes),
      reservedBalance({ ...records, grants: kept }, today, dayMinutes),
    );
    const uses = [...records.uses, ...records.pending];
    if (hourlyLimitExceeded(kept, uses, dayMinutes, { grants, uses }))
      throw new SettingsError(
        "時間単位の年 5 日分を超えます。先に時間単位の取得を取り消してください",
      );
    const after = await tx.leaveGrant.update({
      where: { id },
      data: {
        cancelledAt: new Date(),
        cancelledBy: actor.id,
        cancelReason: requiredText("取消理由", 500).parse(reason),
      },
    });
    await appendAuditLog(tx, {
      actor: actor.email,
      entity: "leave_grant",
      entityId: id,
      action: "leave_grant.cancel",
      before,
      after,
      reason: after.cancelReason,
    });
  });
}

export function registerLeaveUse(
  db: Db,
  actor: Actor,
  employeeId: string,
  workDate: CalendarDate,
  leave: "paid_leave" | "half_paid_leave",
  allowAdvance = true,
) {
  return runInTransaction(db, async (tx) => {
    const company = await writeAccess(tx, actor);
    const employee = await lockEmployee(tx, employeeId);
    date.parse(workDate);
    z.enum(["paid_leave", "half_paid_leave"]).parse(leave);
    if (employee.kind !== "employee") throw new SettingsError("従業員を確認してください");
    const current = await getDay(tx, employeeId, workDate);
    if (
      current?.leave ||
      current?.leaveMinutes ||
      current?.attendanceCredit ||
      (current?.startAt && (!company.attendanceEnabled || leave === "paid_leave"))
    )
      throw new SettingsError("この日は勤務または休暇の記録があります");
    const today = todayInJapan();
    await assertMonthOpen(tx, employeeId, workDate);
    const records = await leaveRecords(tx, employeeId);
    const request = await tx.leaveRequest.findFirst({
      where: {
        employeeId,
        dates: { has: toDbDate(workDate) },
        status: { in: ["pending", "approved"] },
        cancelOf: null,
      },
    });
    if (request)
      throw new SettingsError(
        request.status === "pending"
          ? "この日は休暇を申請中です"
          : "この日は振替か代休の対象です。先に取り消してください",
      );
    const terms = effectiveTerms(await settingsOf(tx), employee.workTerms);
    const dayMinutes = leaveDayMinutes(terms);
    const before = reservedBalance(records, today, dayMinutes);
    const after = reservedBalance(
      { ...records, uses: [...records.uses, { date: workDate, days: paidDays(leave) }] },
      today,
      dayMinutes,
    );
    const shortages = increasedLeaveShortages(before, after);
    if (shortages.length) {
      const { next, limit } = leaveLimit(
        employee,
        terms,
        company.paidLeaveMonthDay,
        records.grants,
        today,
      );
      if (workDate > limit) throw new SettingsError("次の付与の期限までの日付を選んでください");
      if (next && workDate >= next) throw new SettingsError("次の付与の後に申請してください");
      const blocked = allowAdvance
        ? shortages.find((s) => records.pending.some((p) => p.date === s.date))
        : shortages[0];
      if (blocked) throw new SettingsError(shortageMessage(blocked));
    }
    await enterWorkday(tx, {
      actor,
      employeeId,
      workDate,
      expectedRevision: current?.revision ?? 0,
      after: { ...valueOf(current), leave },
      reason: "有給休暇の取得",
      allowAdvance,
    });
    return shortages;
  });
}

export function cancelLeaveUse(
  db: Db,
  actor: Actor,
  employeeId: string,
  workDate: CalendarDate,
  reason: string,
) {
  return runInTransaction(db, async (tx) => {
    await writeAccess(tx, actor);
    await lockEmployee(tx, employeeId);
    await assertMonthOpen(tx, employeeId, date.parse(workDate));
    if (
      await tx.leaveRequest.findFirst({
        where: {
          employeeId,
          status: "approved",
          cancelOf: null,
          dates: { has: toDbDate(workDate) },
        },
      })
    )
      throw new SettingsError("休暇申請から取り消してください");
    const current = await getDay(tx, employeeId, workDate);
    if (!current || !paidDays(current.leave))
      throw new SettingsError("取得の記録を確認してください");
    const before = valueOf(current);
    const cancelReason = requiredText("取消理由", 500).parse(reason);
    const after = await writeDay(
      tx,
      employeeId,
      workDate,
      { ...before, leave: null },
      "entry",
      actor,
    );
    await appendAuditLog(tx, {
      actor: actor.email,
      entity: "attendance_day",
      entityId: employeeId,
      action: "attendance_day.cancel_leave",
      before: { workDate, day: before, revision: current.revision },
      after,
      reason: cancelReason,
    });
  });
}

export function setAttendanceCredit(
  db: Db,
  actor: Actor,
  employeeId: string,
  workDate: CalendarDate,
  credit: "injury" | "shutdown" | null,
) {
  return runInTransaction(db, async (tx) => {
    const company = await writeAccess(tx, actor);
    if (!company.attendanceEnabled) throw new SettingsError("勤怠を有効にしてください");
    await lockEmployee(tx, employeeId);
    await assertMonthOpen(tx, employeeId, date.parse(workDate));
    const day = await getDay(tx, employeeId, workDate);
    if (day?.attendanceCredit === credit) return;
    if (!day || day.leave !== "absence") throw new SettingsError("欠勤日を選んでください");
    const after = z.enum(["injury", "shutdown"]).nullable().parse(credit);
    await tx.attendanceDay.update({
      where: { employeeId_workDate: { employeeId, workDate: day.workDate } },
      data: {
        attendanceCredit: after,
        revision: { increment: 1 },
        updatedBy: actor.id,
        integrationId: null,
      },
    });
    await appendAuditLog(tx, {
      actor: actor.email,
      entity: "attendance_day",
      entityId: employeeId,
      action: "attendance_day.credit",
      before: { workDate, credit: day.attendanceCredit },
      after: { workDate, credit: after },
    });
  });
}
