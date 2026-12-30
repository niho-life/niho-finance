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
