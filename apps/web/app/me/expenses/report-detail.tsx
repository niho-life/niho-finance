import { automaticReadingEnabled } from "@/lib/reader/automatic";
import { actorNames } from "@/lib/actor-names";
import { APPROVAL_SKIPPED_LABEL } from "@niho-finance/db";
import { bookOnlyPurchase } from "@niho-finance/ledger";
import {
  expenseClosedPeriods,
  expenseReportHistory,
  expenseReportLines,
  expenseDealNames,
  expenseDealOptions,
  expenseLineDetails,
  expensePostingTaxes,
  getPreapprovalSettings,
  EXPENSE_REPORT_LABELS,
  type getExpenseReport,
  listExpenseItems,
  recentExpenseTransport,
  todayInJapan,
} from "@niho-finance/db";
import Link from "next/link";
import { type selfServiceIdentity } from "@/lib/authz";
import { db, loadCompanyFeatures } from "@/lib/data";
import { formatDate, formatDateTime, formatYenDisplay } from "@/lib/format";
import { PreapprovalSummary } from "../preapprovals/reference";
import { ApplicationDecisionNote } from "./application-decision-note";
import { ReportControls } from "./report-controls";
import { ReportEditor } from "./report-editor";

export async function ReportDetail({
  report,
  user,
  sheet = false,
  fromActions,
}: {
  report: NonNullable<Awaited<ReturnType<typeof getExpenseReport>>>;
  user: Awaited<ReturnType<typeof selfServiceIdentity>>;
  sheet?: boolean;
  fromActions?: boolean;
}) {
  const prisma = await db();
  const accounting = user.role === "accountant" || user.role === "owner";
  const requester =
    report.claimantId === user.id || (accounting && report.createdBy === user.email);
  const draft = report.status === "draft" || report.status === "returned";
  const approval =
    report.status === "pending" && report.approverId === user.id && report.claimantId !== user.id;
  const canEdit = (draft && requester) || (accounting && report.status === "pending");
  const canVoid =
    (requester && (draft || report.status === "pending")) ||
    (accounting && report.status === "payable");
  const lines = expenseReportLines(report.lines);
  const deals = canEdit ? await expenseDealOptions(prisma) : null;
  const named = report.status === "draft" ? (deals ?? []) : await expenseDealNames(prisma, lines);
  const dealNames = new Map(named.map((d) => [d.id, d.customer + " " + d.title]));
  const taxes = accounting && canEdit ? await expensePostingTaxes(prisma, lines) : [];
  const [types, recent, settings, canCopy] = await Promise.all([
    canEdit ? listExpenseItems(prisma) : [],
    canEdit ? recentExpenseTransport(prisma, user.id) : [],
    canEdit && draft ? getPreapprovalSettings(prisma) : null,
    requester && !draft
      ? loadCompanyFeatures().then(({ expenseRequests }) => expenseRequests)
      : false,
  ]);
  const photos = canEdit
    ? await prisma.document.findMany({
        where: {
          id: { in: lines.flatMap((line) => (line.documentId ? [line.documentId] : [])) },
          mime: {
            in: [
              "image/jpeg",
              "image/png",
              "image/webp",
              "image/heic",
              "image/heif",
              "application/pdf",
            ],
          },
          status: { not: "voided" },
        },
        select: { id: true, mime: true, originalName: true },
      })
    : [];
  const settlementId = report.status === "paid" ? report.claims[0]?.paymentId : null;
  const history = expenseReportHistory(report.history);
  const latestPaymentEvent = [...history]
    .reverse()
    .find(({ action }) => action.startsWith("支払 ") || action === "支払の取消");
  const paymentCancellation =
    latestPaymentEvent?.action === "支払の取消" ? latestPaymentEvent : null;
  const payment = settlementId
    ? await prisma.expensePayment.findUnique({
        where: { id: settlementId },
        select: { paidOn: true },
      })
    : null;
  const names = await actorNames(history.map((entry) => entry.by));
  const total = lines.reduce((sum, line) => sum + BigInt(line.amount), 0n);
  const summary = `${lines.length} 件 · ${formatYenDisplay(total)} 円`;

  return (
    <div className="min-w-0 space-y-4">
      {!sheet ? (
        <div>
          <p className="mb-0.5 text-xs text-muted">立替精算 · {report.claimant.name ?? "申請者"}</p>
          <h2 className="break-words text-lg font-extrabold">{report.title}</h2>
        </div>
      ) : null}
      <p className="flex flex-wrap items-center gap-2 text-xs text-muted">
        <span className="rounded border border-border bg-surface-2 px-2 py-0.5 font-medium text-text">
          {EXPENSE_REPORT_LABELS[report.status]}
        </span>
        {report.approver?.name ? <span>承認者 {report.approver.name}</span> : null}
        {report.approvalSkipped ? <span>{APPROVAL_SKIPPED_LABEL}</span> : null}
      </p>
      <ApplicationDecisionNote status={report.status} history={history} />
      {paymentCancellation ? (
        <p role="status" className="rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn">
          支払の取消 · {formatDateTime(paymentCancellation.at)}
          {paymentCancellation.reason ? ` · ${paymentCancellation.reason}` : ""}
        </p>
      ) : null}
      {payment ? (
        <p className="text-sm font-semibold">
          支払 {formatDate(payment.paidOn.toISOString().slice(0, 10))} · {formatYenDisplay(total)}{" "}
          円
        </p>
      ) : null}
      {report.preapproval ? (
        <PreapprovalSummary source={report.preapproval} {...(approval ? { actual: total } : {})} />
      ) : null}
      {report.comment ? (
        <p className="whitespace-pre-wrap break-words text-sm">{report.comment}</p>
      ) : null}
      {lines.length ? (
        <table className="w-full table-fixed text-sm">
          <thead className="border-b border-border text-xs text-muted">
            <tr>
              <th scope="col" className="px-1 py-2 text-left font-medium">
                明細
              </th>
              <th scope="col" className="w-28 px-1 py-2 text-right font-medium">
                金額（円）
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border border-b border-border">
            {lines.map((line, index) => (
              <tr key={index}>
                <td className="break-words px-1 py-2">
                  <p>
                    {formatDate(line.spentOn)} · {line.itemName}
                  </p>
                  <p className="text-xs text-muted">
                    {line.description}
                    {line.dealId && dealNames.has(line.dealId) && (
                      <span className="block">案件 {dealNames.get(line.dealId)}</span>
                    )}
                    {expenseLineDetails(line) ? " · " + expenseLineDetails(line) : ""}
                    {line.transport
                      ? ` · ${line.transport.departure} → ${line.transport.arrival} · ${line.transport.direction === "round_trip" ? "往復" : "片道"}`
                      : ""}
                    {line.documentId ? (
                      <>
                        {" · "}
                        <Link
                          className="whitespace-nowrap underline"
                          href={`/me/expenses/${report.id}/receipt/${line.documentId}`}
                        >
                          領収書を開く
                        </Link>
                      </>
                    ) : approval ? (
                      " · 証憑なし"
                    ) : null}
                  </p>
                </td>
                <td className="num px-1 py-2 text-right">
                  {formatYenDisplay(BigInt(line.amount))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      <p className="font-semibold">{summary}</p>
      {canCopy ? (
        <Link
          className="text-sm font-semibold underline"
          href={"/me/expenses?new=1&copy=" + encodeURIComponent(report.id)}
        >
          複製する
        </Link>
      ) : null}
      <ReportControls
        fromActions={fromActions}
        key={report.updatedAt.toISOString()}
        id={report.id}
        canApprove={approval}
        canSubmit={false}
        withdrawRevision={requester && report.status === "pending" ? report.revision : undefined}
        canVoid={canVoid}
        draft={report.status === "draft"}
      />
      {settlementId ? (
        <div className="flex flex-wrap gap-3">
          <Link
            className="inline-block text-sm font-semibold underline"
            href={`/me/expenses/settlements/${settlementId}/pdf`}
          >
            精算書を保存
          </Link>
          <Link
            className="text-sm font-semibold underline"
            href={`/me/expenses/settlements/${settlementId}/csv`}
          >
            CSVを保存
          </Link>
        </div>
      ) : null}
      {accounting && (report.claims.length || (report.status === "pending" && lines.length)) ? (
        <details className="border-t border-border pt-3">
          <summary className="cursor-pointer text-sm font-semibold">経理の詳細</summary>
          <ul className="mt-2 divide-y divide-border text-sm">
            {report.claims.length
              ? report.claims.map((claim) => (
                  <li key={claim.id} className="py-1">
                    仕訳 {claim.journalEntry.no} · {claim.account.name} · {claim.taxCategory.name}
                  </li>
                ))
              : lines.map((line, index) => {
                  const kind = types.find((type) => type.id === line.itemId);
                  return (
                    <li key={index} className="py-1">
                      {formatDate(line.spentOn)} · {kind?.account.name ?? "未設定"} ·{" "}
                      {taxes[index]?.selected?.name ?? "税区分を選択"} ·{" "}
                      {formatYenDisplay(BigInt(line.amount))} 円
                    </li>
                  );
                })}
          </ul>
        </details>
      ) : null}
      {history.length ? (
        <details className="border-t border-border pt-3">
          <summary className="cursor-pointer text-sm font-semibold">これまでの記録</summary>
          <ol className="mt-2 space-y-2">
            {history.map(({ action, at, by, reason }, index) => (
              <li key={index} className="break-words text-sm">
                <strong>{action}</strong> · {names[by] ?? "名前未登録"} · {formatDateTime(at)}
                {reason ? <p className="whitespace-pre-wrap">{reason}</p> : null}
              </li>
            ))}
          </ol>
        </details>
      ) : null}
      {canEdit ? (
        <details className="border-t border-border pt-3" open={draft || undefined}>
          <summary className="mb-3 cursor-pointer text-sm font-semibold">明細を編集</summary>
          <ReportEditor
            deals={deals}
            autoRead={automaticReadingEnabled()}
            savedNames={Object.fromEntries(
              photos.map((row) => [row.id, row.originalName ?? "領収書"]),
            )}
            savedPhotos={Object.fromEntries(
              photos
                .filter((row) => row.mime !== "application/pdf")
                .map(({ id }) => [id, `/me/expenses/${report.id}/receipt/${id}`]),
            )}
            key={report.updatedAt.toISOString()}
            today={todayInJapan()}
            closedPeriods={await expenseClosedPeriods(prisma)}
            report={{ id: report.id, title: report.title, comment: report.comment, lines }}
            recent={recent}
            allowSubmit={draft && requester}
            showAccountingFields={accounting}
            postingTaxes={taxes.map(({ selected, options }) => ({ selected, options }))}
            source={report.preapproval}
            threshold={settings?.enabled ? settings.threshold : null}
            types={types.map(
              ({
                id,
                name,
                description,
                isActive,
                problem,
                canPost,
                transportDefault,
                unitPriceTenths,
                taxCategoryCode,
                account,
                bookOnlyReason,
              }) => ({
                id,
                name,
                description,
                available: isActive && (!problem || (accounting && canPost)),
                transportDefault,
                unitPriceTenths,
                taxCategoryCode,
                accountCode: account.code,
                exception: bookOnlyReason ?? bookOnlyPurchase(taxCategoryCode)?.reason.key ?? null,
              }),
            )}
          />
        </details>
      ) : null}
    </div>
  );
}
