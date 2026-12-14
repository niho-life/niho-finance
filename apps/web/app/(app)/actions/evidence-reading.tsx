import {
  countUnreadInboxDocuments,
  listUnreadInboxDocuments,
  summarizeApiUsage,
} from "@niho-finance/db";
import type { CalendarDate } from "@niho-finance/ledger";
import { estimatedCostPerDocumentNanoUsd, formatUsd } from "@niho-finance/reader";
import Link from "next/link";
import { db } from "@/lib/data";
import { readerStatus } from "@/lib/reader/config";
import { japanMonthRange } from "@/lib/reader/month";
import { BulkReader } from "../documents/_components/bulk-reader";

const BULK_LIMIT = 20;

export async function EvidenceReading({
  ids,
  today,
}: {
  ids: readonly string[];
  today: CalendarDate;
}) {
  const { model } = readerStatus();
  if (model === null || ids.length === 0) return null;

  const prisma = await db();
  const [total, unread, usage] = await Promise.all([
    countUnreadInboxDocuments(prisma, ids),
    listUnreadInboxDocuments(prisma, { limit: BULK_LIMIT, ids }),
    summarizeApiUsage(prisma, { service: "reader", ...japanMonthRange(today) }),
  ]);
  const unit = estimatedCostPerDocumentNanoUsd(model);
  return (
    <>
      {unread.length ? (
        <BulkReader
          ids={unread.map((document) => document.id)}
          total={total}
          estimate={{
            batch: formatUsd(unit * BigInt(unread.length)),
            perDocument: formatUsd(unit),
          }}
        />
      ) : null}
      {usage.count ? (
        <p className="mb-3 text-[12px] text-muted">
          今月の読み取り {usage.count.toLocaleString("ja-JP")} 件 ·{" "}
          <Link
            href="/settings/documents-policy"
            className="font-semibold underline underline-offset-4"
          >
            利用状況
          </Link>
        </p>
      ) : null}
    </>
  );
}
