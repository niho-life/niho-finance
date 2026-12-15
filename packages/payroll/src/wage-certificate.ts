import { addDays, type CalendarDate } from "@niho-finance/ledger";
import { addMonthsClamped } from "./leave";

export interface WageCertificatePeriod {
  startsOn: CalendarDate;
  endsOn: CalendarDate;
  basisDays: number | null;
  basisMinutes: number | null;
}

export function wageCertificatePeriods<T extends WageCertificatePeriod>(
  wages: readonly T[],
  cutoff: CalendarDate,
) {
  const earliest = addMonthsClamped(cutoff, -24);
  const inRange = wages
    .filter(({ endsOn }) => earliest <= endsOn && endsOn <= cutoff)
    .sort((a, b) => b.endsOn.localeCompare(a.endsOn));
  let qualifying = 0;
  let qualifyingWithHours = 0;
  const rows: T[] = [];
  for (const row of inRange) {
    rows.push(row);
    const complete = addDays(row.endsOn, 1) >= addMonthsClamped(row.startsOn, 1);
    if (!complete || row.basisDays === null) continue;
    if (row.basisDays >= 11) qualifying++;
    if (row.basisDays >= 11 || (row.basisMinutes ?? 0) >= 80 * 60) qualifyingWithHours++;
    if (qualifying === 12) break;
  }
  return { rows, qualifying, qualifyingWithHours };
}
