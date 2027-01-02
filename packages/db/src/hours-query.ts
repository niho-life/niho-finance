// Requires features: hours
import { addDays, type CalendarDate } from "@niho-finance/ledger";
import { isPublicHoliday, shiftYearMonth, parseYearMonth } from "@niho-finance/payroll";
import { monthlyLabour } from "./hours-math";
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
export async function loadHoursCalendar(
  db: Db,
  period: { date: CalendarDate; view: "week" | "month" },
  options: ActorOptions,
  proxyId?: string,
) {
  return "$transaction" in db
    ? db.$transaction((tx) => readCalendar(tx, period, options, proxyId), {
        isolationLevel: "RepeatableRead",
      })
    : readCalendar(db, period, options, proxyId);
}
async function readCalendar(
  db: Db,
  { date, view }: { date: CalendarDate; view: "week" | "month" },
  options: ActorOptions,
  proxyId?: string,
) {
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
  const period = view === "month" ? monthRange(date.slice(0, 7)) : { from: date, to: date };
  const start = addDays(period.from, -new Date(period.from).getUTCDay());
  const end = addDays(period.to, 6 - new Date(period.to).getUTCDay());
  const range = { gte: toDbDate(start), lte: toDbDate(end) };
  const [deals, categories, rows, versions, work, unfilled, prior, recent] = await Promise.all([
    hourDeals(db),
    db.workCategory.findMany({
      orderBy: [{ position: "asc" }, { name: "asc" }],
      select: { id: true, name: true, isActive: true },
    }),
    db.workHour.findMany({
      where: { userId: subject.id, workDate: range, deletedAt: null },
      select: fields,
      orderBy: [{ workDate: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    }),
    db.workHourDay.findMany({
      where: { userId: subject.id, workDate: range },
      select: { workDate: true, revision: true },
    }),
    subject.employeeId
      ? attendance(db, { from: start, to: end, employeeId: subject.employeeId, schedule: true })
      : null,
    proxy ? [] : missingHours(db, user.id, user.employeeId, today),
    db.workHour.findFirst({
      where: { userId: subject.id, deletedAt: null, workDate: { lt: toDbDate(start) } },
      orderBy: { workDate: "desc" },
      select: { workDate: true },
    }),
    db.workHour.findMany({
      where: {
        userId: subject.id,
        deletedAt: null,
        workDate: { gte: toDbDate(addDays(today, -14)), lt: toDbDate(today) },
      },
      select: { dealId: true, categoryId: true },
    }),
  ]);
  const last = prior
    ? await db.workHour.findMany({
        where: { userId: subject.id, deletedAt: null, workDate: prior.workDate },
        select: fields,
      })
    : [];
  const used = new Set(recent.map(workKey));
  const active = new Set([...rows, ...last].map(workKey));

  const items = [
    ...categories
      .filter((c) => c.isActive || active.has("c:" + c.id))
      .map((c) => ({
        key: "c:" + c.id,
        title: c.name,
        customerName: "",
        open: c.isActive,
        visible: used.has("c:" + c.id),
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
  for (const row of [...rows, ...last])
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
    view,
    end,
    items,
    unfilled,
    proxy: proxy ? { id: proxy.id, name: userDisplayName(proxy) } : null,
    prior: cells(last),
    attendance: !!work?.employees.length,
    days: Array.from(
      { length: 1 + (new Date(end).getTime() - new Date(start).getTime()) / 86400000 },
      (_, i) => {
        const day = addDays(start, i);
        return {
          date: day,
          inPeriod: view === "week" || day.slice(0, 7) === date.slice(0, 7),
          off:
            work?.schedule?.find((d) => d.date === day)?.scheduled === false ||
            (!work?.schedule && holiday(day)),
          revision: versions.find((v) => fromDbDate(v.workDate) === day)?.revision ?? 0,
          rows: cells(rows.filter((r) => fromDbDate(r.workDate) === day)),
          work: work?.days.find((d) => d.date === day) ?? null,
        };
      },
    ),
  };
}
export type HoursCalendar = Awaited<ReturnType<typeof loadHoursCalendar>>;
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
function holiday(date: CalendarDate) {
  return [0, 6].includes(new Date(date).getUTCDay()) || isPublicHoliday(date);
}
export type HoursReportQuery = {
  month: string;
  unit: "day" | "month";
  userIds?: string[];
  dealIds?: string[];
};
export function hoursReportRange({ month, unit, userIds, dealIds }: HoursReportQuery) {
  const months =
    unit === "day"
      ? [month]
      : Array.from({ length: 6 }, (_, i) => shiftYearMonth(parseYearMonth(month), i - 5));
  return {
    from: monthRange(months[0]!).from,
    to: monthRange(month).to,
    months,
    userIds: userIds?.filter(Boolean) ?? [],
    dealIds: dealIds?.filter(Boolean) ?? [],
  };
}
export function readWorkHours(
  db: Db,
  range: {
    from: string;
    to: string;
    userId?: string | undefined;
    userIds?: string[];
    dealIds?: string[];
    after?: string | undefined;
    limit?: number;
  },
) {
  return db.workHour.findMany({
    where: {
      deletedAt: null,
      workDate: { gte: new Date(range.from), lte: new Date(range.to) },
      ...(range.userIds?.length && { userId: { in: range.userIds } }),
      ...(range.dealIds?.length && { dealId: { in: range.dealIds } }),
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
export async function loadHoursReport(db: Db, query: HoursReportQuery, options: ActorOptions) {
  const { month, unit } = query;
  const range = hoursReportRange(query);
  const { from, to, months, userIds, dealIds } = range;
  const { user, closed } = await hoursAccess(db, options, true);

  const today = todayInJapan();
  const [users, records, periods, deals, rates, categories] = await Promise.all([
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
    readWorkHours(db, { from, to }),
    Promise.all(months.map((m) => attendance(db, { ...monthRange(m), schedule: true }))),
    hourDeals(db),
    hourRates(db),
    db.workCategory.findMany({ select: { id: true, name: true } }),
  ]);
  const work = {
    employees: [...new Map(periods.flatMap((p) => p.employees).map((e) => [e.id, e])).values()],
    days: periods.flatMap((p) => p.days),
  };
  const scheduled = new Set(
    periods
      .flatMap((p) => p.schedule ?? [])
      .filter((d) => d.scheduled)
      .map((d) => d.date),
  );
  const useSchedule = periods.some((p) => p.schedule);
  const columns: { key: string; off: boolean }[] = [];
  if (unit === "day") {
    for (let date = from; date <= to; date = addDays(date, 1))
      columns.push({
        key: date,
        off:
          [0, 6].includes(new Date(date).getUTCDay()) ||
          (useSchedule ? !scheduled.has(date) : holiday(date)),
      });
  } else for (const key of months) columns.push({ key, off: false });
  const rows = records.map((r) => ({
    ...r,
    userId: r.user.id,
    dealId: r.deal?.id ?? null,
    categoryId: r.category?.id ?? null,
  }));
  const column = (date: CalendarDate) => (unit === "day" ? date : date.slice(0, 7));
  function totals(list: typeof rows) {
    const values: Record<string, number> = {};
    for (const row of list) {
      const key = column(fromDbDate(row.workDate));
      values[key] = (values[key] ?? 0) + row.minutes;
    }
    return values;
  }
  const labels = new Map([
    ...deals.map((d) => ["d:" + d.id, d.title + " / " + d.customerName] as const),
    ...categories.map((c) => ["c:" + c.id, c.name] as const),
  ]);
  const allPeople = users
    .filter(
      (u) =>
        rows.some((r) => r.userId === u.id) ||
        work.employees.some((e) => e.id === u.employeeId) ||
        (u.isActive && u.role !== "viewer"),
    )
    .map((u) => {
      const recorded = rows.filter((r) => r.userId === u.id);
      const mine = recorded.filter(
        (r) => !dealIds.length || (r.dealId && dealIds.includes(r.dealId)),
      );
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
        columns: totals(mine),
        worked: assigned ? days.reduce((n, d) => n + (d.minutes ?? 0), 0) : null,
        missing: assigned
          ? missing(days, new Set(recorded.map((r) => fromDbDate(r.workDate))), today)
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
  const people = allPeople.filter((p) => !userIds.length || userIds.includes(p.id));
  const selected = rows.filter(
    (r) =>
      (!userIds.length || userIds.includes(r.userId)) &&
      (!dealIds.length || (r.dealId && dealIds.includes(r.dealId))),
  );
  const labour = monthlyLabour(
    selected.flatMap((r) =>
      r.dealId
        ? [{ dealId: r.dealId, month: fromDbDate(r.workDate).slice(0, 7), minutes: r.minutes }]
        : [],
    ),
    rates,
  );
  const unregistered = work.employees
    .filter((e) => !userIds.length && !users.some((u) => u.employeeId === e.id))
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
    unit,
    columns,
    userIds,
    dealIds,
    peopleOptions: allPeople.map(({ id, name }) => ({ id, name })),
    dealOptions: deals.map(({ id, title, customerName }) => ({ id, title, customerName })),
    deals: deals
      .filter((d) =>
        dealIds.length ? dealIds.includes(d.id) : d.open || selected.some((r) => r.dealId === d.id),
      )
      .map((d) => {
        const entries = labour.filter((r) => r.dealId === d.id);
        return {
          ...d,
          columns: totals(selected.filter((r) => r.dealId === d.id)),
          minutes: entries.reduce((n, r) => n + r.minutes, 0),
          cost: entries.some((r) => r.cost === null)
            ? null
            : entries.reduce((n, r) => n + (r.cost ?? 0n), 0n),
        };
      }),
  };
}
export type HoursReport = Awaited<ReturnType<typeof loadHoursReport>>;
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
