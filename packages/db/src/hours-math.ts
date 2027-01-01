// Requires features: hours
export function parseHours(input: string, limit = 1440): number | null {
  const value = input.trim().normalize("NFKC");
  if (!value) return 0;
  const time = /^(\d+):([0-5]\d)$/.exec(value);
  if (time) {
    const minutes = Number(time[1]) * 60 + Number(time[2]);
    return minutes <= limit ? minutes : null;
  }
  if (!/^\d+(?:\.\d+)?$/.test(value)) return null;
  const [whole, fraction = ""] = value.split(".");
  const scale = 10n ** BigInt(fraction.length);
  const units = BigInt(whole! + fraction);
  if (units * 60n > BigInt(limit) * scale) return null;
  return Number((units * 60n + scale / 2n) / scale);
}

export { formatHours } from "@niho-finance/ledger";
export function hourDifference(worked: number, recorded: number) {
  const difference = worked - recorded;
  return { difference, remaining: Math.max(0, Math.min(difference, 1440 - recorded)) };
}
export function isHourTarget(isOpen: boolean | null, ordered: boolean, completed: boolean) {
  return isOpen ?? (ordered && !completed);
}
export type Rate = { month: string; amount: bigint };
export function rateForMonth(rates: Rate[], month: string) {
  let current: Rate | undefined;
  for (const rate of rates)
    if (rate.month <= month && (!current || rate.month > current.month)) current = rate;
  return current?.amount ?? null;
}
export function labourCost(minutes: number, rate: bigint | null) {
  return rate === null ? null : (rate * BigInt(minutes)) / 60n;
}
export function monthlyLabour(
  rows: { dealId: string; month: string; minutes: number }[],
  rates: Rate[],
) {
  const grouped = new Map<string, (typeof rows)[number]>();
  for (const row of rows) {
    const key = row.month + ":" + row.dealId;
    const group = grouped.get(key);
    if (group) group.minutes += row.minutes;
    else grouped.set(key, { ...row });
  }
  return [...grouped.values()].map((row) => ({
    ...row,
    cost: labourCost(row.minutes, rateForMonth(rates, row.month)),
  }));
}
