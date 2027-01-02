import { payrollVisibility } from "@/lib/authz";
import {
  CORRECTION_KINDS,
  getJournalEntryDetail,
  loadEntryFormOptions,
  todayInJapan,
  VOUCHER_KINDS,
} from "@niho-finance/db";
import { displayDate, type EntryKind } from "@niho-finance/ledger";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { PageHeader } from "@/components/ui/page-header";
import { db } from "@/lib/data";
import { entryNo } from "@/lib/format";
import { entryHref, reportReturnHref } from "../../../reports/_lib/links";
import { voucherDraft } from "../../_components/voucher-draft";
import { VoucherForm } from "../../_components/voucher-form";

export const metadata: Metadata = { title: "取引の訂正" };

function isCorrectionKind(kind: EntryKind): kind is (typeof CORRECTION_KINDS)[number] {
  return (CORRECTION_KINDS as readonly string[]).includes(kind);
}

/**
 * 訂正 (11 §6): the 伝票 form filled with the original. Registering voids the original (a reversal)
 * and posts the new entry in one transaction. Not for voided entries, reversals or closed years.
 */
export default async function CorrectEntryPage({
  params,
  searchParams,
}: PageProps<"/entries/[id]/correct">) {
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const reportReturn = reportReturnHref(query.reportReturn);
  const prisma = await db();
  const detail = await getJournalEntryDetail(prisma, id, await payrollVisibility());
  if (!detail) notFound();
  if (detail.withdrawalPayments || detail.blockedReason !== null || detail.reversalDate === null) {
    const href = entryHref(detail.id, reportReturn);
    redirect(`${href}${reportReturn ? "&" : "?"}blocked=correct`);
  }

  const kind: EntryKind = isCorrectionKind(detail.kind) ? detail.kind : "normal";
  const kinds = [...new Set<EntryKind>([...VOUCHER_KINDS, kind])];
  const entryDate =
    detail.isLocked && detail.firstOpenDate ? detail.firstOpenDate : detail.entryDate;
  const { initial, includeIds, original } = voucherDraft(detail, kind, entryDate);
  const options = await loadEntryFormOptions(prisma, { includeIds });

  return (
    <>
      <PageHeader
        title={`${entryNo(detail.no)} の訂正`}
        meta={detail.description}
        back={{ href: entryHref(detail.id, reportReturn), label: entryNo(detail.no) }}
      />
      <VoucherForm
        options={options}
        today={todayInJapan()}
        initial={initial}
        kinds={kinds}
        reportReturn={reportReturn}
        mode={{
          kind: "correct",
          entryId: detail.id,
          no: detail.no,
          notice: `${entryNo(detail.no)} を取り消して、新しい仕訳を登録します。反対仕訳は ${displayDate(detail.reversalDate)} 付です`,
          dateHelp: detail.isLocked
            ? `${entryNo(detail.no)} の日付（${displayDate(detail.entryDate)}）は締めているため、開いている最初の日付にしています`
            : null,
          original,
        }}
      />
    </>
  );
}
