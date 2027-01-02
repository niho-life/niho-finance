import { z } from "zod";
import { appendAuditLog, type Db } from "./audit";
import { syncCalendarItems } from "./calendar";
import { fromDbDate, toDbDate, todayInJapan } from "./dates";
import { SettingsError } from "./errors";
import { optionalDate } from "./schemas/fields";
import { requireCompanyRow } from "./settings-read";
import { type WriteOptions } from "./settings";
import { lockSettings, runInTransaction } from "./transaction";

const noticeInput = z.object({
  status: z.enum(["pending", "filed", "opted-out"]),
  filedOn: optionalDate("提出日"),
});

export async function saveElectronicBooksNotice(db: Db, input: unknown, options: WriteOptions) {
  const { status, filedOn } = noticeInput.parse(input);
  await runInTransaction(db, async (tx) => {
    await lockSettings(tx, "company");
    await lockSettings(tx, "fiscalYears");
    const company = await requireCompanyRow(tx);
    if (
      status === "filed" &&
      (!filedOn || filedOn < fromDbDate(company.foundedOn) || filedOn > todayInJapan())
    ) {
      throw new SettingsError("設立日から今日までの提出日を入力してください", { field: "filedOn" });
    }
    const data = {
      electronicBooksNoticeFiledOn: status === "filed" && filedOn ? toDbDate(filedOn) : null,
      electronicBooksNoticeOptedOut: status === "opted-out",
    };
    const before = {
      electronicBooksNoticeFiledOn: company.electronicBooksNoticeFiledOn,
      electronicBooksNoticeOptedOut: company.electronicBooksNoticeOptedOut,
    };
    if (
      before.electronicBooksNoticeFiledOn?.getTime() ===
        data.electronicBooksNoticeFiledOn?.getTime() &&
      before.electronicBooksNoticeOptedOut === data.electronicBooksNoticeOptedOut
    )
      return;
    await tx.company.update({ where: { id: company.id }, data });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "company.electronic_books_notice",
      entity: "company",
      entityId: company.id,
      before,
      after: data,
    });
    await syncCalendarItems(tx, options);
  });
}
