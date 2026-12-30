import { isCalendarDate, type CalendarDate } from "@niho-finance/ledger";
import {
  increasedLeaveShortages,
  leaveAmount,
  leaveBalance,
  leaveDayMinutes,
  type PaidUse,
} from "@niho-finance/payroll";
import { shortDate } from "@/components/attendance/time";
import { formatDate } from "@/lib/format";
import type { Person } from "./data";

export function progress(person: Person) {
  const period = person.periods.at(-1);
  if (!period) return "対象外";
  if (!period.remaining) return "達成";
  const text = period.status === "期限切れで不足" ? period.remaining + " 日不足" : period.status;
  return text + "（" + shortDate(period.through) + "まで）";
}

export function nextGrant(person: Person) {
  if (!person.active) return "—";
  if (person.missingHire) return "入社日が未登録";
  if (person.due) return "付与待ち";
  return person.proposal
    ? formatDate(person.proposal.baseOn) + "・" + person.proposal.days + " 日"
    : "—";
}

/** 申請可能 is shown only when planned or requested days make it differ from 残日数. */
export function balanceMetrics(row: {
  remaining: number;
  available: number;
  planned: number;
  requested: number;
  expiring: number;
  remainingMinutes?: number;
  plannedMinutes?: number;
  requestedMinutes?: number;
  availableMinutes?: number;
  expiringMinutes?: number;
}) {
  const values: [string, string][] = [["残日数", leaveAmount(row.remaining, row.remainingMinutes)]];
  if (row.planned || row.plannedMinutes)
    values.push(["予定", leaveAmount(row.planned, row.plannedMinutes)]);
  if (row.requested || row.requestedMinutes)
    values.push(["申請中", leaveAmount(row.requested, row.requestedMinutes)]);
  if (values.length > 1)
    values.push(["申請可能", leaveAmount(row.available, row.availableMinutes)]);
  if (row.expiring || row.expiringMinutes)
    values.push(["90 日以内に期限", leaveAmount(row.expiring, row.expiringMinutes)]);
  return values;
}

export function advanceText(shortages: readonly PaidUse[]) {
  return shortages
    .map((s) => formatDate(s.date) + "・" + leaveAmount(s.days, s.minutes))
    .join("、");
}

/** 会社が 1 日・半日を登録するときの不足。`blocked` なら前借りにもできない。 */
export function advance(person: Person, today: CalendarDate, date: string, half: boolean) {
  if (!isCalendarDate(date)) return {};
  const uses = [...person.history, ...person.pending].filter((h) => h.date !== date);
  const shortages = increasedLeaveShortages(
    person,
    leaveBalance(
      person.grants,
      [...uses, { date, days: half ? 0.5 : 1 }],
      today,
      [date, ...uses.map((u) => u.date)].sort().at(-1),
      leaveDayMinutes(person.terms),
    ),
  );
  if (!shortages.length) return {};
  if (person.next && date >= person.next) return { blocked: "次の付与の後に登録してください" };
  const reserved = shortages.find((s) => person.pending.some((p) => p.date === s.date));
  if (reserved) return { blocked: formatDate(reserved.date) + " の有給休暇が不足します" };
  return { shortage: advanceText(shortages) + "の前借りになります" };
}
