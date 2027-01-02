// Requires features: hours
import { addDays, type CalendarDate } from "@niho-finance/ledger";
import { type Db } from "./audit";
import type { ActorOptions } from "./actor-types";
import { fromDbDate, toDbDate, todayInJapan } from "./dates";
import { getCompanyFeatures } from "./company-features";
import { features } from "./features";
import type { AttendanceDays, AttendanceRange } from "./features/types";
import { hoursAccess, hourDeals, hourRates, dealLabour, monthRange, workKey } from "./hours";
import { canSetHourRate, userDisplayName } from "./users";
import { SettingsError } from "./errors";

async function attendance(db: Db, range: AttendanceRange): Promise<AttendanceDays> {
  return (
    (await features.find((f) => f.attendanceDays)?.attendanceDays?.(db, range)) ?? {
      employees: [],
      days: [],
    }
  );
}
function missing(days: AttendanceDays["days"], dates: Set<string>, today: CalendarDate) {
  return days
    .filter((d) => d.date < today && d.state === "finished" && d.minutes && !dates.has(d.date))
    .map((d) => d.date);
}
export async function missingHours(
  db: Db,
  userId: string,
  employeeId: string | null,
  today: CalendarDate,
) {
  if (!employeeId) return [];
  const from = addDays(today, -14),
    to = addDays(today, -1);
  const [work, rows] = await Promise.all([
    attendance(db, { from, to, employeeId }),
    db.workHour.findMany({
      where: { userId, deletedAt: null, workDate: { gte: toDbDate(from), lte: toDbDate(to) } },
      select: { workDate: true },
    }),
  ]);
  return missing(work.days, new Set(rows.map((r) => fromDbDate(r.workDate))), today);
}
const fields = {
  dealId: true,
  categoryId: true,
  minutes: true,
  note: true,
  workDate: true,
  userId: true,
} as const;
export async function loadHoursWeek(
  db: Db,
  date: CalendarDate,
  options: ActorOptions,
  proxyId?: string,
) {
  return "$transaction" in db
    ? db.$transaction((tx) => readWeek(tx, date, options, proxyId), {
        isolationLevel: "RepeatableRead",
      })
    : readWeek(db, date, options, proxyId);
}
async function readWeek(db: Db, date: CalendarDate, options: ActorOptions, proxyId?: string) {
  const { user, closed } = await hoursAccess(db, options, !!proxyId);
  const today = todayInJapan();
  const proxy =
    proxyId && proxyId !== user.id
      ? await db.user.findUnique({
          where: { id: proxyId },
          select: {
            id: true,
            name: true,
            email: true,
            isActive: true,
            employeeId: true,
            employee: { select: { leftOn: true } },
          },
        })
      : null;
  if (
    proxyId &&
    proxyId !== user.id &&
    (user.role !== "owner" ||
      !proxy ||
      (proxy.isActive && (!proxy.employee?.leftOn || fromDbDate(proxy.employee.leftOn) >= today)))
  )
    throw new SettingsError("代理修正は無効な利用者と退職者に限ります");
  const subject = proxy ?? user;
  const start = addDays(date, -((new Date(date).getUTCDay() + 6) % 7));
  const end = addDays(start, 6);
  const range = { gte: toDbDate(addDays(start, -14)), lte: toDbDate(end) };
  const [deals, categories, rows, versions, work, unfilled, prior] = await Promise.all([
    hourDeals(db),
    db.workCategory.findMany({
      orderBy: [{ position: "asc" }, { name: "asc" }],
      select: { id: true, name: true, isActive: true },
    }),
    db.workHour.findMany({
      where: { userId: subject.id, workDate: range, deletedAt: null },
      select: fields,
      orderBy: { workDate: "asc" },
    }),
    db.workHourDay.findMany({
      where: { userId: subject.id, workDate: range },
      select: { workDate: true, revision: true },
    }),
    subject.employeeId
      ? attendance(db, { from: start, to: end, employeeId: subject.employeeId })
      : null,
    proxy ? [] : missingHours(db, user.id, user.employeeId, today),
    db.workHour.findFirst({
      where: { userId: subject.id, deletedAt: null, workDate: { lt: toDbDate(start) } },
      orderBy: { workDate: "desc" },
      select: { workDate: true },
    }),
  ]);
  const last = prior
    ? await db.workHour.findMany({
        where: { userId: subject.id, deletedAt: null, workDate: prior.workDate },
        select: fields,
      })
    : [];
  const used = new Set(rows.map(workKey));
  const week = rows.filter((r) => fromDbDate(r.workDate) >= start);
  const active = new Set(week.map(workKey));
  const targets = deals
    .filter((d) => d.open)
    .map(({ id, title, customerName }) => ({ id, title, customerName }));
  const items = [
    ...categories
      .filter((c) => c.isActive || active.has("c:" + c.id))
      .map((c) => ({
        key: "c:" + c.id,
        title: c.name,
        customerName: "",
        open: c.isActive,
        visible: true,
      })),
    ...deals
      .filter((d) => d.open || active.has("d:" + d.id))
      .map((d) => ({
        key: "d:" + d.id,
        title: d.title,
        customerName: d.customerName,
        open: d.open,
        visible: used.has("d:" + d.id) || d.assigneeId === subject.id,
      })),
  ];
  for (const row of week)
    if (!items.some((i) => i.key === workKey(row)))
      items.push({
        key: workKey(row),
        title: "削除済みの案件",
        customerName: "",
        open: false,
        visible: true,
      });
  const cells = (list: typeof rows) =>
    list.map((r) => ({ key: workKey(r), minutes: r.minutes, note: r.note ?? "" }));
  return {
    date,
    start,
    today,
    closed,
    targets,
    items,
    unfilled,
    proxy: proxy ? { id: proxy.id, name: userDisplayName(proxy) } : null,
    prior: cells(last),
    attendance: !!work?.employees.length,
    days: Array.from({ length: 7 }, (_, i) => {
      const day = addDays(start, i);
      return {
        date: day,
        revision: versions.find((v) => fromDbDate(v.workDate) === day)?.revision ?? 0,
        rows: cells(week.filter((r) => fromDbDate(r.workDate) === day)),
        work: work?.days.find((d) => d.date === day) ?? null,
      };
    }),
  };
}
export type HoursWeek = Awaited<ReturnType<typeof loadHoursWeek>>;
export async function loadHoursSettings(db: Db, options: ActorOptions) {
  const { user, closed } = await hoursAccess(db, options, true);
  const [categories, rates] = await Promise.all([
    db.workCategory.findMany({ orderBy: [{ position: "asc" }, { name: "asc" }] }),
    hourRates(db),
  ]);
  const canEstimate =
    canSetHourRate(user) &&
    !!features.find((f) => f.payAverage) &&
    (await getCompanyFeatures(db)).payroll;
  return {
    categories,
    rates,
    closed,
    canEstimate,
    owner: user.role === "owner",
    canSet: canSetHourRate(user),
  };
}
export async function closingWarnings(db: Db, month: string, options: ActorOptions) {
  const { closed } = await hoursAccess(db, options, true);
  const { to } = monthRange(month);
  if (closed && closed >= to) return [];
  // 工数を始める前の勤務は数えない。会社で最初に記録した月から見る。
  const first = await db.workHour.findFirst({
    where: { deletedAt: null },
    orderBy: { workDate: "asc" },
    select: { workDate: true },
  });
  const begin = first ? monthRange(fromDbDate(first.workDate).slice(0, 7)).from : null;
  const start = closed ? addDays(closed, 1) : begin && begin <= to ? begin : monthRange(month).from;
  const [users, rows] = await Promise.all([
    db.user.findMany({
      where: { employeeId: { not: null } },
      select: { employeeId: true, id: true, name: true, email: true },
    }),
    db.workHour.findMany({
      where: { deletedAt: null, workDate: { gte: toDbDate(start), lte: toDbDate(to) } },
      select: { userId: true, workDate: true },
    }),
  ]);
  const assigned = new Map(users.map((u) => [u.employeeId, u]));
  const recorded = new Set(rows.map((r) => r.userId + ":" + fromDbDate(r.workDate)));
  const today = todayInJapan();
  const counts = new Map<string, { name: string; count: number }>();
  for (let from = start; from <= to; from = addDays(from, 62)) {
    const end = addDays(from, 61);
    const work = await attendance(db, { from, to: end < to ? end : to });
    const names = new Map(work.employees.map((e) => [e.id, e.name]));
    for (const day of work.days) {
      const user = assigned.get(day.employeeId);
      if (
        day.state !== "finished" ||
        !day.minutes ||
        day.date >= today ||
        (user && recorded.has(user.id + ":" + day.date))
      )
        continue;
      const item = counts.get(day.employeeId) ?? {
        name: user?.name ?? names.get(day.employeeId)!,
        count: 0,
      };
      item.count++;
      counts.set(day.employeeId, item);
    }
  }
  return [...counts.values()];
}
export function readWorkHours(
  db: Db,
  range: {
    from: string;
    to: string;
    userId?: string | undefined;
    after?: string | undefined;
    limit?: number;
  },
) {
  return db.workHour.findMany({
    where: {
      deletedAt: null,
      workDate: { gte: new Date(range.from), lte: new Date(range.to) },
      ...(range.userId && { userId: range.userId }),
      ...(range.after && { id: { gt: range.after } }),
    },
    select: {
      id: true,
      workDate: true,
      minutes: true,
      note: true,
      user: { select: { id: true, name: true, email: true } },
      deal: { select: { id: true, title: true, customer: { select: { name: true } } } },
      category: { select: { id: true, name: true } },
    },
    orderBy: range.limit ? { id: "asc" } : [{ workDate: "asc" }, { id: "asc" }],
    ...(range.limit && { take: range.limit + 1 }),
  });
}
export async function loadHoursMonth(db: Db, month: string, options: ActorOptions) {
  const { user, closed } = await hoursAccess(db, options, true);
  const { from, to } = monthRange(month);
  const today = todayInJapan();
  const [users, rows, work, deals, labour, categories] = await Promise.all([
    db.user.findMany({
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        isActive: true,
        employeeId: true,
        employee: { select: { leftOn: true } },
      },
      orderBy: { name: "asc" },
    }),
    db.workHour.findMany({
      where: { workDate: { gte: toDbDate(from), lte: toDbDate(to) }, deletedAt: null },
      select: fields,
      orderBy: { workDate: "asc" },
    }),
    attendance(db, { from, to }),
    hourDeals(db),
    dealLabour(db),
    db.workCategory.findMany({ select: { id: true, name: true } }),
  ]);
  const labels = new Map([
    ...deals.map((d) => ["d:" + d.id, d.title + " / " + d.customerName] as const),
    ...categories.map((c) => ["c:" + c.id, c.name] as const),
  ]);
  const people = users
    .filter(
      (u) =>
        rows.some((r) => r.userId === u.id) ||
        work.employees.some((e) => e.id === u.employeeId) ||
        (u.isActive && u.role !== "viewer"),
    )
    .map((u) => {
      const mine = rows.filter((r) => r.userId === u.id);
      const days = work.days.filter((d) => d.employeeId === u.employeeId);
      const assigned = work.employees.some((e) => e.id === u.employeeId);
      const project = mine.reduce((n, r) => n + (r.dealId ? r.minutes : 0), 0);
      const internal = mine.reduce((n, r) => n + (r.categoryId ? r.minutes : 0), 0);
      return {
        id: u.id,
        name:
          u.name ?? work.employees.find((e) => e.id === u.employeeId)?.name ?? userDisplayName(u),
        proxy:
          user.role === "owner" &&
          (!u.isActive || (!!u.employee?.leftOn && fromDbDate(u.employee.leftOn) < today)),
        project,
        internal,
        total: project + internal,
        worked: assigned ? days.reduce((n, d) => n + (d.minutes ?? 0), 0) : null,
        missing: assigned
          ? missing(days, new Set(mine.map((r) => fromDbDate(r.workDate))), today)
          : null,
        rows: mine.map((r) => ({
          date: fromDbDate(r.workDate),
          key: workKey(r),
          title: labels.get(workKey(r)) ?? "削除済みの案件",
          minutes: r.minutes,
          note: r.note,
        })),
        days,
      };
    });
  const unregistered = work.employees
    .filter((e) => !users.some((u) => u.employeeId === e.id))
    .map((e) => ({
      ...e,
      worked: work.days
        .filter((d) => d.employeeId === e.id)
        .reduce((n, d) => n + (d.minutes ?? 0), 0),
      missing: missing(
        work.days.filter((d) => d.employeeId === e.id),
        new Set(),
        today,
      ),
    }));
  return {
    month,
    closed,
    today,
    people,
    unregistered,
    attendance: (await getCompanyFeatures(db)).attendance,
    deals: deals.map((d) => {
      const record = labour?.months.find((r) => r.dealId === d.id && r.month === month);
      return { ...d, minutes: record?.minutes ?? 0, cost: record?.cost ?? null };
    }),
  };
}
export type HoursMonth = Awaited<ReturnType<typeof loadHoursMonth>>;
/** 1 つの案件の、月ごと・人ごとの時間と人件費。 */
export async function loadDealHours(db: Db, dealId: string, options: ActorOptions) {
  await hoursAccess(db, options, true);
  const deal = (await hourDeals(db)).find((d) => d.id === dealId);
  if (!deal) return null;
  const [labour, rows] = await Promise.all([
    dealLabour(db),
    db.workHour.findMany({
      where: { dealId, deletedAt: null },
      select: {
        workDate: true,
        minutes: true,
        userId: true,
        user: { select: { name: true, email: true, employee: { select: { name: true } } } },
      },
    }),
  ]);
  const months = (labour?.months ?? [])
    .filter((m) => m.dealId === dealId)
    .sort((a, b) => b.month.localeCompare(a.month))
    .map(({ month, minutes, cost }) => {
      const people = new Map<string, { id: string; name: string; minutes: number }>();
      for (const r of rows) {
        if (fromDbDate(r.workDate).slice(0, 7) !== month) continue;
        const person = people.get(r.userId) ?? {
          id: r.userId,
          name: r.user.name ?? r.user.employee?.name ?? userDisplayName(r.user),
          minutes: 0,
        };
        person.minutes += r.minutes;
        people.set(r.userId, person);
      }
      return {
        month,
        minutes,
        cost,
        people: [...people.values()].sort((a, b) => b.minutes - a.minutes),
      };
    });
  return {
    deal,
    months,
    minutes: months.reduce((n, m) => n + m.minutes, 0),
    cost: months.reduce((n, m) => n + (m.cost ?? 0n), 0n),
    missing: months.some((m) => m.cost === null),
  };
}
export type DealHoursDetail = NonNullable<Awaited<ReturnType<typeof loadDealHours>>>;
