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
}) {
  const values: [string, string][] = [["残日数", row.remaining + " 日"]];
  if (row.planned) values.push(["予定", row.planned + " 日"]);
  if (row.requested) values.push(["申請中", row.requested + " 日"]);
  if (row.planned || row.requested) values.push(["申請可能", row.available + " 日"]);
  if (row.expiring) values.push(["90 日以内に期限", row.expiring + " 日"]);
  return values;
}
