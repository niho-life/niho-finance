import type { ManualOpenTrade } from "./prisma";
import { fromDbDate } from "./dates";
import { SettingsError } from "./errors";

type OriginTrade = Pick<
  ManualOpenTrade,
  | "id"
  | "direction"
  | "accountId"
  | "occurredOn"
  | "title"
  | "sourceNumber"
  | "voidedAt"
  | "cancelEntryId"
> & {
  journalEntry: {
    id: string;
    entryDate: Date;
    description: string;
    status: string;
    no: number;
  } | null;
};

export function tradeOrigin<T extends OriginTrade>(trade: T) {
  const entry: T["journalEntry"] = trade.journalEntry;
  const active = !trade.voidedAt && !trade.cancelEntryId;
  if (entry)
    return {
      date: fromDbDate(entry.entryDate),
      title: entry.description,
      href: `/entries/${entry.id}`,
      accountId: trade.accountId,
      entry,
      active: active && entry.status === "posted",
    };
  if (!trade.occurredOn || !trade.title || !trade.accountId)
    throw new SettingsError("引き継ぎの内容を確認してください");
  return {
    date: fromDbDate(trade.occurredOn),
    title: [trade.sourceNumber, trade.title].filter(Boolean).join(" "),
    href:
      trade.direction === "receivable"
        ? `/receivables/manual/${trade.id}`
        : `/payables/manual/${trade.id}`,
    accountId: trade.accountId,
    entry: null,
    active,
  };
}

export const journalSummary = {
  id: true,
  no: true,
  entryDate: true,
  description: true,
  status: true,
} as const;
