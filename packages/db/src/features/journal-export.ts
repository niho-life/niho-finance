import { pendingJournalExport } from "../journal-export";
import type { CalendarDate } from "@niho-finance/ledger";
import type { Db } from "../audit";
import type { ActionItem } from "../action-center";

import type { Feature } from "./types";

export const journalExport: Feature = {
  async *actions(db, today, options) {
    if (options.commentRole !== "viewer" && !options.books) yield await exportReminder(db, today);
  },
};

export async function exportReminder(db: Db, today: CalendarDate): Promise<ActionItem[]> {
  const previous = new Date(`${today.slice(0, 7)}-01T00:00:00+09:00`);
  const overdue = await db.journalEntry.findFirst({
    where: { ...pendingJournalExport, createdAt: { lt: previous } },
    select: { id: true },
  });
  if (!overdue) return [];
  const count = await db.journalEntry.count({ where: pendingJournalExport });
  return count
    ? [
        {
          key: "journal-export",
          kind: "problem",
          category: "record",
          date: today,
          title: `渡していない仕訳が ${count} 件あります`,
          status: "未渡し",
          label: "書き出しを開く",
          href: "/export",
        },
      ]
    : [];
}
