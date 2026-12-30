import {
  addDays,
  addMonthsClamped,
  dateParts,
  daysBetween,
  lastDayOfMonth,
  type CalendarDate,
} from "@niho-finance/ledger";

const table = [
  [0, 0, 0, 0, 0, 0, 0],
  [1, 2, 2, 2, 3, 3, 3],
  [3, 4, 4, 5, 6, 6, 7],
  [5, 6, 6, 8, 9, 10, 11],
  [7, 8, 9, 10, 12, 13, 15],
  [10, 11, 12, 14, 16, 18, 20],
];

export function statutoryLeave(
  round: number,
  weekdays: number,
  weeklyMinutes: number,
  annualDays?: number,
) {
  const row =
    weeklyMinutes >= 1800
      ? 5
      : annualDays === undefined
        ? Math.min(5, weekdays)
        : [48, 73, 121, 169, 217].filter((min) => annualDays >= min).length;
  return table[row]![Math.min(7, round) - 1]!;
}

export function leaveExpiry(baseOn: CalendarDate) {
  return addDays(addMonthsClamped(baseOn, 24), -1);
}

function nextCommonDay(previous: CalendarDate, monthDay: string) {
  const [month, day] = monthDay.split("-").map(Number);
  const date = (year: number) => {
    const end = lastDayOfMonth(year, month!);
    return (end.slice(0, 8) +
      String(Math.min(day!, dateParts(end).day)).padStart(2, "0")) as CalendarDate;
  };
  const year = dateParts(previous).year;
  return date(year) > previous ? date(year) : date(year + 1);
}

export function proposeLeave(input: {
  hiredOn: CalendarDate;
  today: CalendarDate;
  monthDay: string | null;
  weekdays: number;
  weeklyMinutes: number;
  granted: readonly CalendarDate[];
}) {
  const { hiredOn, today, monthDay, weekdays, weeklyMinutes, granted } = input;
  let baseOn = addMonthsClamped(hiredOn, 6);
  let from = hiredOn;
  let round = 1;
  while (true) {
    const next = monthDay
      ? nextCommonDay(baseOn, monthDay)
      : addMonthsClamped(hiredOn, 6 + round * 12);
    // A skipped year still counts towards seniority.
    if (next > today && !granted.includes(baseOn))
      return {
        baseOn,
        from,
        round,
        days: statutoryLeave(round, weekdays, weeklyMinutes),
        weekdays,
        weeklyMinutes,
      };
    from = baseOn;
    baseOn = next;
    round++;
  }
}

export interface PaidGrant {
  baseOn: CalendarDate;
  expiresOn: CalendarDate;
  days: number;
  statutoryDays: number | null;
  openingUsed: number;
  source: string;
  advance?: boolean;
}
export interface PaidUse {
  date: CalendarDate;
  days: number;
}
export function paidDays(leave: string | null) {
  return leave === "paid_leave" ? 1 : leave === "half_paid_leave" ? 0.5 : 0;
}
export function leaveBalance<T extends PaidGrant>(
  grants: readonly T[],
  uses: readonly PaidUse[],
  today: CalendarDate,
) {
  const rows = grants
    .filter((g) => g.baseOn <= today)
    .sort((a, b) => a.baseOn.localeCompare(b.baseOn))
    .map((g) => ({ ...g, remaining: g.days - g.openingUsed }));
  const history = uses
    .filter((u) => u.date <= today)
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((use) => {
      let shortage = use.days;
      const allocations = [];
      for (const grant of rows) {
        if (!shortage || grant.baseOn > use.date) break;
        if (grant.expiresOn < use.date || !grant.remaining) continue;
        const days = Math.min(shortage, grant.remaining);
        grant.remaining -= days;
        shortage -= days;
        allocations.push({ baseOn: grant.baseOn, days });
      }
      return { ...use, allocations, shortage };
    });
  let remaining = 0,
    expiring = 0;
  for (const row of rows) {
    if (row.expiresOn < today) row.remaining = 0;
    remaining += row.remaining;
    if (daysBetween(today, row.expiresOn) <= 90) expiring += row.remaining;
  }
  return {
    remaining,
    expiring,
    grants: rows,
    history,
    shortages: history
      .filter((h) => h.shortage > 0)
      .map(({ date, shortage }) => ({ date, days: shortage })),
  };
}

function requiredDays(start: CalendarDate, end: CalendarDate) {
  const a = dateParts(start),
    b = dateParts(end);
  const months = (b.year - a.year) * 12 + b.month - a.month;
  const anniversary = addMonthsClamped(start, months);
  const whole = anniversary > end ? months - 1 : months;
  const anchor = addMonthsClamped(start, whole);
  const length = daysBetween(anchor, addMonthsClamped(start, whole + 1));
  const numerator = (whole * length + daysBetween(anchor, end)) * 10;
  const denominator = length * 12;
  return Math.trunc((numerator + denominator - 1) / denominator) / 2;
}

export function fiveDayPeriods(
  grants: readonly PaidGrant[],
  uses: readonly PaidUse[],
  today: CalendarDate,
) {
  const periods: { start: CalendarDate; end: CalendarDate; check: boolean }[] = [];
  let partial = 0;
  let first: CalendarDate | undefined;
  for (const grant of [...grants].sort((a, b) => a.baseOn.localeCompare(b.baseOn))) {
    if (grant.baseOn > today) break;
    const check = grant.source === "opening" && grant.statutoryDays === null;
    const days = check ? grant.days : (grant.statutoryDays ?? 0);
    if (grant.advance) {
      if (!first || grant.baseOn >= addMonthsClamped(first, 12)) {
        first = grant.baseOn;
        partial = 0;
      }
      partial += days;
      if (partial < 10) continue;
    } else if (days < 10) continue;
    partial = 0;
    first = undefined;
    const start = grant.baseOn;
    const end = addMonthsClamped(start, 12);
    const previous = periods.at(-1);
    if (previous && previous.end > start) {
      previous.end = end;
      previous.check ||= check;
    } else periods.push({ start, end, check });
  }
  return periods.map(({ start, end, check }) => {
    const required = requiredDays(start, end);
    const taken =
      uses.reduce(
        (sum, u) => sum + (u.date >= start && u.date < end && u.date <= today ? u.days : 0),
        0,
      ) +
      grants.reduce(
        (sum, g) =>
          sum + (g.baseOn >= start && g.baseOn < end && g.baseOn <= today ? g.openingUsed : 0),
        0,
      );
    const remaining = Math.max(0, required - taken);
    return {
      start,
      through: addDays(end, -1),
      required,
      taken,
      remaining,
      check,
      status:
        remaining === 0 ? "達成" : today >= end ? "期限切れで不足" : "あと " + remaining + " 日",
    };
  });
}

export function leaveAttendance(
  from: CalendarDate,
  until: CalendarDate,
  days: readonly { date: CalendarDate; workday: boolean; present: boolean; excluded: boolean }[],
) {
  const covered = new Map(days.map((d) => [d.date, d]));
  let total = 0,
    present = 0,
    complete = true;
  for (let date = from; date < until; date = addDays(date, 1)) {
    const day = covered.get(date);
    if (!day) {
      complete = false;
      continue;
    }
    if (!day.workday || day.excluded) continue;
    total++;
    if (day.present) present++;
  }
  return {
    total,
    present,
    complete,
    rate: total ? Math.trunc((present * 1000) / total) / 10 : null,
  };
}
