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

interface LeaveSchedule {
  hiredOn: CalendarDate;
  monthDay: string | null;
  weekdays: number;
  weeklyMinutes: number;
  granted: readonly Pick<PaidGrant, "baseOn" | "days" | "statutoryDays" | "source">[];
}

function* leaveRounds({ hiredOn, monthDay, weekdays, weeklyMinutes, granted }: LeaveSchedule) {
  const grants = [...granted].sort((a, b) => a.baseOn.localeCompare(b.baseOn));
  let anchor = hiredOn;
  let offset = 6;
  let from = hiredOn;
  let baseOn = addMonthsClamped(anchor, offset);
  for (let round = 1; ; round++) {
    const days = statutoryLeave(round, weekdays, weeklyMinutes);
    let total = 0;
    const completedOn = grants.find((g) => {
      if (g.baseOn < from || (round > 1 && g.baseOn === from) || g.baseOn > baseOn) return false;
      total += g.days;
      return g.baseOn === baseOn || (days > 0 && total >= days);
    })?.baseOn;
    const actual = completedOn ?? baseOn;
    if (actual < baseOn) {
      anchor = actual;
      offset = 0;
    }
    offset += 12;
    const next = monthDay ? nextCommonDay(actual, monthDay) : addMonthsClamped(anchor, offset);
    yield { baseOn, from, round, days, granted: total, completedOn, next };
    from = actual;
    baseOn = next;
  }
}

export function proposeLeave(input: LeaveSchedule & { today: CalendarDate }) {
  for (const { completedOn, next, ...round } of leaveRounds(input)) {
    if (!completedOn && next > input.today)
      return {
        ...round,
        weekdays: input.weekdays,
        weeklyMinutes: input.weeklyMinutes,
      };
  }
  throw new RangeError("付与日を確認してください");
}

export function openingStatutoryDays(input: LeaveSchedule, baseOn: CalendarDate, days: number) {
  for (const period of leaveRounds(input)) {
    if (period.next > baseOn) return Math.min(days, period.days);
  }
  throw new RangeError("基準日を確認してください");
}

export interface PaidGrant {
  baseOn: CalendarDate;
  expiresOn: CalendarDate;
  days: number;
  statutoryDays: number | null;
  openingUsed: number;
  source: "statutory" | "manual" | "opening";
  advance?: boolean;
  dayMinutes?: number | null;
}
export function leaveDayMinutes(terms: {
  startMinutes: number;
  endMinutes: number;
  breakMinutes: number;
}) {
  return Math.trunc((terms.endMinutes - terms.startMinutes - terms.breakMinutes + 59) / 60) * 60;
}

export function leaveAmount(days: number, minutes = 0) {
  const hours = Math.trunc(minutes / 60);
  const time = [hours ? hours + " 時間" : "", minutes % 60 ? (minutes % 60) + " 分" : ""]
    .filter(Boolean)
    .join(" ");
  return [days || !minutes ? days + " 日" : "", time].filter(Boolean).join("と ");
}

export interface PaidUse {
  minutes?: number;
  dayMinutes?: number | null;
  date: CalendarDate;
  days: number;
}
export function paidDays(leave: string | null) {
  return leave === "paid_leave" ? 1 : leave === "half_paid_leave" ? 0.5 : 0;
}
export function increasedLeaveShortages(
  before: { shortages: PaidUse[] },
  after: { shortages: PaidUse[] },
) {
  return after.shortages.filter((s) => {
    const previous = before.shortages.find((b) => b.date === s.date);
    const size = s.dayMinutes ?? previous?.dayMinutes ?? 480;
    return (
      s.days * size + (s.minutes ?? 0) > (previous?.days ?? 0) * size + (previous?.minutes ?? 0)
    );
  });
}

function convert(minutes: number, from: number, to: number) {
  return Math.trunc((minutes * to + from * 60 - 1) / (from * 60)) * 60;
}

/** Minutes over the five-day limit, by the start of the year they fall in. */
function hourlyExcess(grants: readonly PaidGrant[], uses: readonly PaidUse[], dayMinutes: number) {
  const excess = new Map<CalendarDate, number>();
  const given = grants.filter((g) => g.days);
  // An extra grant on top of the statutory one does not start a new year.
  const statutory = given.filter((g) => g.source !== "manual" || g.statutoryDays);
  const bases = (statutory.length ? statutory : given).map((g) => g.baseOn).sort();
  const ordered = [...uses].filter((u) => u.minutes).sort((a, b) => a.date.localeCompare(b.date));
  let start: CalendarDate | undefined;
  let remaining = 0;
  let size = dayMinutes;
  for (const use of ordered) {
    const base = bases.filter((day) => day <= use.date).at(-1) ?? use.date;
    let year = dateParts(use.date).year - dateParts(base).year;
    if (addMonthsClamped(base, year * 12) > use.date) year--;
    const anniversary = addMonthsClamped(base, year * 12);
    const next = use.dayMinutes ?? dayMinutes;
    if (start !== anniversary) {
      start = anniversary;
      remaining = 5 * next;
    } else if (size !== next) {
      remaining = Math.trunc(remaining / size) * next + convert(remaining % size, size, next);
    }
    size = next;
    remaining -= use.minutes!;
    if (remaining < 0) excess.set(anniversary, -remaining);
  }
  return excess;
}

/** Whether a year goes further over the limit than it did `before`. */
export function hourlyLimitExceeded(
  grants: readonly PaidGrant[],
  uses: readonly PaidUse[],
  dayMinutes: number,
  before: { grants: readonly PaidGrant[]; uses: readonly PaidUse[] } = { grants, uses: [] },
) {
  const previous = hourlyExcess(before.grants, before.uses, dayMinutes);
  return [...hourlyExcess(grants, uses, dayMinutes)].some(
    ([start, minutes]) => minutes > (previous.get(start) ?? 0),
  );
}

export function leaveBalance<T extends PaidGrant>(
  grants: readonly T[],
  uses: readonly PaidUse[],
  today: CalendarDate,
  through: CalendarDate = today,
  dayMinutes = grants.at(-1)?.dayMinutes ?? 480,
) {
  const rows = grants
    .filter((g) => g.baseOn <= today)
    .sort((a, b) => a.baseOn.localeCompare(b.baseOn))
    .map((g) => ({
      ...g,
      remaining: g.days - g.openingUsed,
      remainingMinutes: 0,
      size: g.dayMinutes ?? dayMinutes,
    }));
  function resize(row: (typeof rows)[number], size: number) {
    if (row.size === size) return;
    row.remainingMinutes = convert(row.remainingMinutes, row.size, size);
    row.remaining += Math.trunc(row.remainingMinutes / size);
    row.remainingMinutes %= size;
    row.size = size;
  }
  const history = uses
    .filter((u) => u.date <= through)
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((use) => {
      const size = use.dayMinutes ?? dayMinutes;
      let need = use.days * size + (use.minutes ?? 0);
      const allocations = [];
      for (const grant of rows) {
        if (!need || grant.baseOn > use.date) break;
        if (grant.expiresOn < use.date || (!grant.remaining && !grant.remainingMinutes)) continue;
        resize(grant, size);
        const available = grant.remaining * size + grant.remainingMinutes;
        const taken = Math.min(need, available);
        need -= taken;
        const rest = available - taken;
        // Keep half days intact when a whole day can cover the hours.
        const keepHalf = grant.remaining % 1 !== 0 && rest >= size / 2 && !!use.minutes;
        const half = (!use.minutes && rest % (size / 2) === 0) || rest % 60 !== 0;
        grant.remaining = keepHalf
          ? Math.trunc((rest - size / 2) / size) + 0.5
          : half
            ? Math.trunc((rest * 2) / size) / 2
            : Math.trunc(rest / size);
        // Half of an odd-hour day leaves 30 minutes that no unit can use, so round up.
        grant.remainingMinutes = Math.trunc((rest - grant.remaining * size + 59) / 60) * 60;
        if (grant.remainingMinutes === size) {
          grant.remaining++;
          grant.remainingMinutes = 0;
        }
        const days = use.minutes && taken % 60 === 0 ? 0 : Math.trunc((taken * 2) / size) / 2;
        const minutes = taken - days * size;
        allocations.push({ baseOn: grant.baseOn, days, ...(minutes ? { minutes } : {}) });
      }
      const shortage = use.minutes ? 0 : Math.trunc((need * 2) / size) / 2;
      return { ...use, allocations, shortage, shortageMinutes: need - shortage * size };
    });
  let remaining = 0,
    remainingMinutes = 0,
    expiring = 0,
    expiringMinutes = 0;
  for (const row of rows) {
    if (row.expiresOn < today) {
      row.remaining = 0;
      row.remainingMinutes = 0;
    }
    resize(row, dayMinutes);
    remaining += row.remaining;
    remainingMinutes += row.remainingMinutes;
    if (daysBetween(today, row.expiresOn) <= 90) {
      expiring += row.remaining;
      expiringMinutes += row.remainingMinutes;
    }
  }
  return {
    remaining: remaining + Math.trunc(remainingMinutes / dayMinutes),
    remainingMinutes: remainingMinutes % dayMinutes,
    expiring: expiring + Math.trunc(expiringMinutes / dayMinutes),
    expiringMinutes: expiringMinutes % dayMinutes,
    grants: rows,
    history,
    shortages: history
      .filter((h) => h.shortage || h.shortageMinutes)
      .map(({ date, shortage, shortageMinutes, dayMinutes: size }) => ({
        date,
        days: shortage,
        ...(shortageMinutes ? { minutes: shortageMinutes, dayMinutes: size ?? dayMinutes } : {}),
      })),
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
  const ordered = grants
    .filter((g) => g.baseOn <= today)
    .sort((a, b) => a.baseOn.localeCompare(b.baseOn));
  const latestOpening = ordered.filter((g) => g.source === "opening").at(-1);
  for (const grant of ordered) {
    if (!grant.days || (grant.source === "opening" && grant !== latestOpening)) continue;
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
