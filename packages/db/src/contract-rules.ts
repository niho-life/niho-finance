import { addDays, addMonthsClamped, dateParts, type CalendarDate } from "@niho-finance/ledger";

export const CONTRACT_KINDS = [
  "outsourcing",
  "sale",
  "lease",
  "nda",
  "maintenance",
  "terms",
  "other",
] as const;

export type ContractKind = (typeof CONTRACT_KINDS)[number];

export type ContractRenewal = "auto" | "none" | "open";

export type ContractAmountUnit = "month" | "year" | "once";

export type ContractState = "review" | "active" | "ending" | "ended";

export const CONTRACT_KIND_LABELS: Record<ContractKind, string> = {
  outsourcing: "業務委託",
  sale: "売買",
  lease: "賃貸借",
  nda: "秘密保持",
  maintenance: "保守",
  terms: "利用規約",
  other: "その他",
};

export const CONTRACT_RENEWAL_LABELS: Record<ContractRenewal, string> = {
  auto: "自動で更新",
  none: "更新しない",
  open: "期限なし",
};

export const CONTRACT_AMOUNT_UNIT_LABELS: Record<ContractAmountUnit, string> = {
  month: "月",
  year: "年",
  once: "一括",
};

export const CONTRACT_STATE_LABELS: Record<ContractState, string> = {
  review: "確認待ち",
  active: "有効",
  ending: "終了予定",
  ended: "終了",
};

export type ContractTerm = {
  startsOn: CalendarDate | null;
  endsOn: CalendarDate | null;
  renewal: ContractRenewal;
  renewMonths: number | null;
  noticeValue: number | null;
  noticeUnit: "month" | "day" | null;
  confirmedThrough: CalendarDate | null;
  endedOn: CalendarDate | null;
};

export type ContractDates = {
  /** The end of the period that runs today. */
  periodEnd: CalendarDate | null;
  deadline: CalendarDate | null;
  /** The end of the period the deadline is about: 「続ける」 confirms up to here. */
  settles: CalendarDate | null;
  state: ContractState;
};

/** A contract that renews more often than this is not asked about at every renewal. */
const ASKED_MONTHS = 3;

export function contractDeadline(term: ContractTerm, today: CalendarDate): ContractDates {
  const { startsOn, endsOn, renewal, renewMonths, confirmedThrough, endedOn } = term;
  if (endedOn) {
    const state = endedOn < today ? "ended" : "ending";
    return { periodEnd: endedOn, deadline: null, settles: null, state };
  }
  const review = (deadline: CalendarDate) =>
    addDays(deadline, -30) <= today ? ("review" as const) : ("active" as const);
  if (!endsOn) return { periodEnd: null, deadline: null, settles: null, state: "active" };
  if (renewal !== "auto" || !renewMonths || renewMonths < 1)
    return { periodEnd: endsOn, deadline: endsOn, settles: null, state: review(endsOn) };

  // Months are counted from the day after the end, so that a February end stays one.
  const next = addDays(endsOn, 1);
  const end = (index: number) => addDays(addMonthsClamped(next, renewMonths * index), -1);
  const [a, b] = [dateParts(next), dateParts(today)];
  const months = (b.year - a.year) * 12 + b.month - a.month;
  let index = Math.max(0, Math.floor(months / renewMonths));
  if (end(index) < today) index += 1;
  const periodEnd = end(index);
  while (confirmedThrough && end(index) <= confirmedThrough) index += 1;
  const settles = end(index);

  const longFirst = startsOn !== null && addMonthsClamped(startsOn, ASKED_MONTHS) <= next;
  if (renewMonths < ASKED_MONTHS && !(index === 0 && longFirst))
    return { periodEnd, deadline: null, settles: null, state: "active" };
  const { noticeValue, noticeUnit } = term;
  const deadline =
    noticeValue === null || !noticeUnit
      ? settles
      : noticeUnit === "day"
        ? addDays(settles, -noticeValue)
        : addDays(addMonthsClamped(addDays(settles, 1), -noticeValue), -1);
  return { periodEnd, deadline, settles, state: review(deadline) };
}

/**
 * What is settled when the terms are entered: a period whose deadline has passed renews whatever is
 * decided now, so that the first question is about the next one.
 */
export function settledAtEntry(term: ContractTerm, today: CalendarDate): CalendarDate | null {
  let confirmedThrough: CalendarDate | null = null;
  for (;;) {
    const { deadline, settles } = contractDeadline({ ...term, confirmedThrough }, today);
    if (!deadline || !settles || deadline >= today) return confirmedThrough;
    confirmedThrough = settles;
  }
}

/** Whether the terms that set the deadline are the same: what was confirmed then still holds. */
export function sameTerms(a: ContractTerm, b: ContractTerm): boolean {
  return (["endsOn", "renewal", "renewMonths", "noticeValue", "noticeUnit"] as const).every(
    (key) => a[key] === b[key],
  );
}
