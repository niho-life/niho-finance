import { addDays } from "@niho-finance/ledger";
import type { Db } from "./audit";
import { fromDbDate } from "./dates";
import { SettingsError } from "./errors";
export async function carriedTradeCutoff(db: Db) {
  const [registered, first] = await Promise.all([
    db.journalImport.findFirst({ where: { status: "registered" }, select: { throughDate: true } }),
    db.fiscalYear.findFirst({ orderBy: { no: "asc" }, select: { startDate: true } }),
  ]);
  if (!first) throw new SettingsError("最初の期がまだありません。初期設定から作ってください");
  const start = fromDbDate(first.startDate);
  return {
    start,
    date: registered ? fromDbDate(registered.throughDate) : addDays(start, -1),
    imported: !!registered,
  };
}
