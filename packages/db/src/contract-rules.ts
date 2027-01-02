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
  endsOn: CalendarDate | null;
  renewal: ContractRenewal;
  renewMonths: number | null;
  noticeValue: number | null;
  noticeUnit: "month" | "day" | null;
  confirmedThrough: CalendarDate | null;
  endedOn: CalendarDate | null;
};

export function contractDeadline(
  term: ContractTerm,
  today: CalendarDate,
): { periodEnd: CalendarDate | null; deadline: CalendarDate | null; state: ContractState } {
  const { endsOn, renewal, renewMonths, noticeValue, noticeUnit, confirmedThrough, endedOn } = term;
  let periodEnd = endsOn;
  let deadline = endsOn;
  if (renewal === "auto" && endsOn && renewMonths && renewMonths > 0) {
    const start = addDays(endsOn, 1);
    const a = dateParts(start);
    const b = dateParts(today);
    const months = (b.year - a.year) * 12 + b.month - a.month;
    let n = Math.max(0, Math.floor(months / renewMonths));
    const end = (index: number) => addDays(addMonthsClamped(start, renewMonths * index), -1);
    periodEnd = end(n);
    if (periodEnd < today) periodEnd = end(++n);
    const target = confirmedThrough && confirmedThrough >= periodEnd ? end(n + 1) : periodEnd;
    deadline = target;
    if (noticeValue !== null && noticeUnit) {
      deadline =
        noticeUnit === "day"
          ? addDays(target, -noticeValue)
          : addDays(addMonthsClamped(addDays(target, 1), -noticeValue), -1);
    }
  }
  const state = endedOn
    ? endedOn < today
      ? "ended"
      : "ending"
    : deadline && addDays(deadline, -30) <= today
      ? "review"
      : "active";
  return { periodEnd, deadline, state };
}
