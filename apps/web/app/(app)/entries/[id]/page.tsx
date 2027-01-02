import { DocumentDealPanel } from "@/lib/document-deals";
import { OwnDetail } from "@/lib/own/detail";
import { AttachExpenseSchedule } from "../_components/expense-schedule-fields";
import { payrollVisibility } from "@/lib/authz";
import {
  chainedEntryIds,
  checkEntryEvidence,
  describeRecurringSource,
  getJournalEntryDetail,
  getSaleReceiptCandidate,
  loadEntryHistory,
  listBookComments,
  type JournalEntryDetail,
  isInventoryEntry,
  isMonthlyAdjustmentEntry,
} from "@niho-finance/db";
import {
  displayDate,
  ENTRY_KIND_LABELS,
  recurringMonthLabel,
  SOURCE_KIND_LABELS,
} from "@niho-finance/ledger";
import { loadCompanyFeatures } from "@/lib/data";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { ButtonLink } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { currentUser } from "@/lib/authz";
import { db } from "@/lib/data";
import { entryNo, formatDate, formatDateTime } from "@/lib/format";
import { CommentPanel } from "../../_comments/comment-panel";
import { manualTradeHref } from "../../_manual-trades/href";
import { EntryDocuments } from "../../documents/_components/entry-documents";
import { entryCorrectionHref, reportReturnHref } from "../../reports/_lib/links";
import { newSaleReceiptHref, receiptDetailHref } from "../../sales/receipt-links";
import { EntryHistory } from "../_components/entry-history";
import { SaveTemplateMenu } from "../_components/save-template-menu";
import { EntryLinesTable } from "../_components/entry-lines-table";
import { listHref } from "../_components/list-query";
import { canCopyEntry, recordCopyHref } from "../_components/record-copy";
import { VoidEntryButton } from "../_components/void-entry-button";

export const metadata: Metadata = { title: "取引の詳細" };

function Band({ tone = "muted", children }: { tone?: "muted" | "warn"; children: ReactNode }) {
  return (
    <p
      className={`rounded-lg px-3.5 py-2.5 text-[14px] ${
        tone === "warn" ? "bg-warn-soft text-warn" : "bg-surface-2 text-text"
      }`}
    >
      {children}
    </p>
  );
}

function EntryLink({ entry }: { entry: { id: string; no: number } }) {
  return (
    <Link href={`/entries/${entry.id}`} className="font-bold underline underline-offset-4">
      {entryNo(entry.no)}
    </Link>
  );
}

/** The state bands of the detail (11 §5): 取消済み / 反対仕訳 / 訂正 / 締め済み. */
function Bands({
  detail,
  blocked,
  payrollDetail,
}: {
  detail: JournalEntryDetail;
  blocked: boolean;
  payrollDetail: boolean;
}) {
  const bands: ReactNode[] = [];
  if (detail.status === "voided") {
    bands.push(
      <Band key="voided">
        取消済み（理由: {detail.voidReason ?? "—"}）。
        {detail.reversal ? (
          <>
            反対仕訳 <EntryLink entry={detail.reversal} />
          </>
        ) : null}
      </Band>,
    );
  }
  if (detail.reversalOf) {
    bands.push(
      <Band key="reversal">
        <EntryLink entry={detail.reversalOf} /> を取り消す反対仕訳
      </Band>,
    );
  }
  if (detail.replacedBy) {
    bands.push(
      <Band key="replaced">
        <EntryLink entry={detail.replacedBy} /> に訂正しました
      </Band>,
    );
  }
  for (const original of detail.replaces) {
    bands.push(
      <Band key={`replaces-${original.id}`}>
        <EntryLink entry={original} /> の訂正
      </Band>,
    );
  }
  const lockedThrough = detail.fiscalYear.lockedThrough;
  if (detail.isLocked && lockedThrough) {
    bands.push(
      <Band key="locked">
        {displayDate(lockedThrough)} までは締めています。
        {detail.reversalDate
          ? `訂正と取消は ${displayDate(detail.reversalDate)} 付で登録します`
          : null}
      </Band>,
    );
  }
  // Reasons the bands above do not already tell (決算済み, 決算整理中, no open day left).
  const told = detail.status === "voided" || detail.kind === "reversal";
  if (detail.blockedReason && (blocked || (!told && !detail.withdrawalPayments))) {
    bands.push(
      <Band key="blocked" tone="warn">
        {blocked ? `訂正できません。${detail.blockedReason}` : detail.blockedReason}
        {detail.fiscalYear.status === "closed" || detail.fiscalYear.status === "closing" ? (
          <Link
            href={`/closing?tab=year-end&year=${detail.fiscalYear.no}#year-state`}
            className="ml-2 font-bold underline underline-offset-4"
          >
            決算を開く
          </Link>
        ) : null}
        {/* An entry of 請求 is voided on its document (decision 2026-10-29). */}
        {detail.sourceKind === "invoice" && detail.sourceId ? (
          <Link
            href={`/invoices/${detail.sourceId}`}
            className="ml-2 font-bold underline underline-offset-4"
          >
            請求書を開く
          </Link>
        ) : null}
        {detail.sourceKind === "payroll" && payrollDetail ? (
          <Link href="/payroll" className="ml-2 font-bold underline underline-offset-4">
            給与を開く
          </Link>
        ) : null}
        {/* An entry of 立替精算 is voided there (23-users-and-expenses §5.2). */}
        {detail.sourceKind === "expense" ? (
          <Link href="/expenses" className="ml-2 font-bold underline underline-offset-4">
            立替精算を開く
          </Link>
        ) : null}
      </Band>,
    );
  }
  if (detail.manualTrade) {
    bands.push(
      <Band key="manual-trade">
        <Link
          className="font-bold underline underline-offset-4"
          href={manualTradeHref(detail.manualTrade.direction, detail.manualTrade.id)}
        >
          {detail.manualTrade.direction === "receivable" ? "入金予定を開く" : "支払予定を開く"}
        </Link>
      </Band>,
    );
  }
  if (bands.length === 0) return null;
  return <div className="mb-4 flex flex-col gap-2">{bands}</div>;
}

/** 取引の詳細 (11 §5): the state, the lines, 訂正・取消 and the history. */
export default async function EntryDetailPage({
  params,
  searchParams,
}: PageProps<"/entries/[id]">) {
  const { id } = await params;
  const query = await searchParams;
  const reportReturn = reportReturnHref(query.reportReturn);
  const prisma = await db();
  const detail = await getJournalEntryDetail(prisma, id, await payrollVisibility());
  if (!detail) notFound();
  const user = await currentUser();
  const viewer = user.state === "registered" && user.role === "viewer";
  const [history, threads] = await Promise.all([
    viewer ? [] : loadEntryHistory(prisma, chainedEntryIds(detail), await payrollVisibility()),
    listBookComments(prisma, "entry", id),
  ]);
  const replyTo = typeof query.reply === "string" ? query.reply : undefined;
  // 生成元 of an entry registered from a recurring item (21-cashflow §10.8).
  const recurring =
    detail.sourceKind === "recurring"
      ? await describeRecurringSource(prisma, detail.sourceId)
      : null;
  const canWrite =
    user.state !== "unregistered" && (user.role === "owner" || user.role === "accountant");
  const sale = canWrite ? await getSaleReceiptCandidate(prisma, id) : null;
  const canChange =
    !sale?.currentReceiptId &&
    canWrite &&
    (detail.blockedReason === null || detail.withdrawalPayments) &&
    detail.reversalDate !== null;
  const expenses =
    ((canChange && !detail.withdrawalPayments) ||
      (canWrite &&
        detail.manualTrade?.direction === "payable" &&
        detail.status === "posted" &&
        detail.fiscalYear.status === "open")) &&
    !detail.isLocked &&
    detail.kind === "normal" &&
    ["manual", "wallet_txn"].includes(detail.sourceKind)
      ? detail.lines.filter((line) => line.side === "debit" && line.accountKind === "expense")
      : [];
  const evidence =
    canChange && !detail.withdrawalPayments ? (await checkEntryEvidence(prisma, id)).target : null;
  const meta = [
    formatDate(detail.entryDate),
    ENTRY_KIND_LABELS[detail.kind],
    SOURCE_KIND_LABELS[detail.sourceKind],
    ...(detail.externalNumber ? [`先方番号 ${detail.externalNumber}`] : []),
    ...(viewer ? [] : [`${detail.createdBy} が ${formatDateTime(detail.createdAt)} に登録`]),
  ].join(" · ");

  return (
    <>
      <PageHeader
        title={entryNo(detail.no)}
        meta={meta}
        back={
          viewer
            ? { href: "/actions?category=record", label: "要対応" }
            : reportReturn
              ? { href: reportReturn, label: "帳簿" }
              : { href: listHref(query.list), label: "取引" }
        }
        actions={
          canWrite ? (
            <>
              {sale ? (
                <ButtonLink
                  href={
                    sale.currentReceiptId
                      ? receiptDetailHref(sale.currentReceiptId, "")
                      : newSaleReceiptHref(id)
                  }
                  size="sm"
                >
                  {sale.currentReceiptId ? "領収書を開く" : "領収書を作る"}
                </ButtonLink>
              ) : null}
              {expenses.length > 0 && (
                <AttachExpenseSchedule entryId={id} date={detail.entryDate} lines={expenses} />
              )}
              {canCopyEntry(detail.kind) &&
              !isInventoryEntry(detail) &&
              !isMonthlyAdjustmentEntry(detail) ? (
                <>
                  <ButtonLink href={recordCopyHref(detail.id)} size="sm" variant="ghost">
                    コピーして記録
                  </ButtonLink>
                  {detail.sourceKind === "payroll" ? null : (
                    <SaveTemplateMenu
                      description={detail.description}
                      entryId={detail.id}
                      lines={detail.lines.map((line) => ({
                        label: `${line.side === "debit" ? "借方" : "貸方"} ${line.accountName}`,
                        amount: line.amount.toString(),
                      }))}
                    />
                  )}
                </>
              ) : null}
              {canChange && detail.reversalDate ? (
                <>
                  {!detail.withdrawalPayments && (
                    <ButtonLink href={entryCorrectionHref(detail.id, reportReturn)} size="sm">
                      訂正
                    </ButtonLink>
                  )}
                  <VoidEntryButton
                    withdrawalPayments={detail.withdrawalPayments}
                    entryId={detail.id}
                    no={detail.no}
                    reversalDate={detail.reversalDate}
                    lockedThrough={detail.isLocked ? detail.fiscalYear.lockedThrough : null}
                    evidenceId={evidence?.documentId ?? null}
                  />
                </>
              ) : null}
            </>
          ) : undefined
        }
      />
      <h2 className="mb-3 text-[17px] font-bold break-words">{detail.description}</h2>
      <Bands {...await payrollVisibility()} detail={detail} blocked={query.blocked === "correct"} />
      <EntryLinesTable detail={detail} showSegments={(await loadCompanyFeatures()).segments} />
      <DocumentDealPanel kind="journal" id={id} />
      <EntryDocuments entryId={detail.id} canWrite={canWrite} />
      <p className="mt-2 text-[12px] text-muted">
        第 {detail.fiscalYear.no} 期 · 生成元{" "}
        {recurring?.name ? (
          <Link href="/settings/recurring" className="underline underline-offset-4 hover:text-text">
            {SOURCE_KIND_LABELS.recurring} {recurring.name}（{recurringMonthLabel(recurring.month)}
            分）
          </Link>
        ) : (
          SOURCE_KIND_LABELS[detail.sourceKind]
        )}
      </p>
      <div className="my-4 lg:ml-auto lg:max-w-xl">
        <CommentPanel
          subject={{ target: "entry", targetId: id }}
          threads={threads}
          replyTo={replyTo}
          canResolve={canWrite}
        />
      </div>
      {viewer ? null : <EntryHistory rows={history} />}
      <OwnDetail on="entry" id={id} />
    </>
  );
}
