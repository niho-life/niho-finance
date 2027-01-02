import {
  attendanceClock,
  splitCommute,
  type Commuting,
  type ShortTimeCategory,
} from "@niho-finance/payroll";
import { formatYenInput, parseYenInput, formatYen, type CalendarDate } from "@niho-finance/ledger";
export interface WageFieldsValue {
  payType: "monthly" | "hourly" | "daily";
  unitPay: string;
  dailyWorkMinutes: string;
  commuteDaily: boolean;
  shortTime: ShortTimeCategory;
  commuteMethod: Commuting["commuteMethod"];
  commuteFare: string;
  commuteKm: string;
  commuteParking: string;
  commuteToll: string;
  basePay: string;
  commuteAllowance: string;
}

interface WageTerms {
  payType: WageFieldsValue["payType"];
  unitPay: bigint | null;
  dailyWorkMinutes: number | null;
  commuteDaily: boolean;
}
export function wageDefaults(employee?: Commuting & WageTerms & { shortTime: ShortTimeCategory }) {
  return {
    ...payTypeDefaults(employee),
    shortTime: employee?.shortTime ?? "regular",
    commuteMethod: employee?.commuteMethod ?? "unset",
    commuteFare: formatYenInput(employee?.commuteMethod === "unset" ? null : employee?.commuteFare),
    commuteKm: employee && employee.commuteMethod !== "unset" ? String(employee.commuteKm) : "",
    commuteParking: formatYenInput(employee?.commuteParking ?? null),
    commuteToll: formatYenInput(employee?.commuteToll ?? null),
  };
}

export function payTypeDefaults(employee?: WageTerms) {
  return {
    payType: employee?.payType ?? "monthly",
    unitPay: employee?.unitPay ? formatYenInput(employee.unitPay) : "",
    dailyWorkMinutes: employee?.dailyWorkMinutes ? attendanceClock(employee.dailyWorkMinutes) : "",
    commuteDaily: employee?.commuteDaily ?? false,
  };
}

export function wageInput(value: WageFieldsValue) {
  const clock = /^(\d{1,2}):([0-5]\d)$/.exec(value.dailyWorkMinutes.normalize("NFKC").trim());
  return {
    ...value,
    ...(value.commuteMethod === "transit" || value.commuteMethod === "both"
      ? {}
      : { commuteFare: "" }),
    ...(value.commuteMethod === "vehicle" || value.commuteMethod === "both"
      ? {}
      : { commuteKm: "", commuteParking: "", commuteToll: "" }),
    dailyWorkMinutes:
      value.payType === "monthly" ? null : clock ? Number(clock[1]) * 60 + Number(clock[2]) : "",
  };
}

export const COMMUTE_UNSET_WARNING = "月 15 万円を超える通勤手当 · 通勤の方法が未設定";

/** The split a payment made today would get; a daily allowance is shown for 20 days. */
export function commuteDisplay(value: WageFieldsValue) {
  const { commuteMethod: method, commuteFare, commuteKm } = value;
  if ((method === "transit" || method === "both") && !commuteFare.trim()) return null;
  if ((method === "vehicle" || method === "both") && !commuteKm.trim()) return null;
  const amount = (parseYenInput(value.commuteAllowance) ?? 0n) * (value.commuteDaily ? 20n : 1n);
  const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
  const { limit, taxable, warning } = splitCommute(amount, today as CalendarDate, {
    commuteMethod: method,
    commuteKm: Number(commuteKm.normalize("NFKC")),
    commuteFare: parseYenInput(commuteFare) ?? 0n,
    commuteParking: parseYenInput(value.commuteParking) ?? 0n,
    commuteToll: parseYenInput(value.commuteToll) ?? 0n,
  });
  if (warning) return { warning, text: COMMUTE_UNSET_WARNING };
  if (limit === null) return null;
  return {
    warning,
    text: `${value.commuteDaily ? "月 20 日分 · " : ""}非課税の限度 ${formatYen(limit)} 円 · 課税 ${formatYen(taxable)} 円`,
  };
}
