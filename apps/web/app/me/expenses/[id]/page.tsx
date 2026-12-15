import {
  expenseReportHistory,
  expenseReportLines,
  EXPENSE_REPORT_LABELS,
  getExpenseReport,
  recentExpenseTransport,
  listExpenseItems,
  todayInJapan,
} from "@niho-finance/db";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/ui/page-header";
import { selfServiceIdentity } from "@/lib/authz";
import { db } from "@/lib/data";
import { formatYenDisplay } from "@/lib/format";
import { ReportControls } from "../report-controls";
import { ReportEditor } from "../report-editor";

export default async function ExpenseReportPage({ params }: PageProps<"/me/expenses/[id]">) {
  const { id } = await params;
  const user = await selfServiceIdentity();
  const prisma = await db();
  const report = await getExpenseReport(prisma, id, user);
  if (!report) notFound();
  const roleCanAccount = user.role === "accountant" || user.role === "owner";
  const requester =
    report.claimantId === user.id || (roleCanAccount && report.createdBy === user.email);
  const draft = report.status === "draft" || report.status === "returned";
  const approval =
    report.status === "pending" && report.approverId === user.id && report.claimantId !== user.id;
  const canEdit = (draft && requester) || (roleCanAccount && report.status === "pending");
  const lines = expenseReportLines(report.lines);
  const types = canEdit ? await listExpenseItems(prisma) : [];
  const recent = canEdit ? await recentExpenseTransport(prisma, user.id) : [];
  const settlementId = report.status === "paid" ? report.claims[0]?.paymentId : null;
  const total = lines.reduce((sum, line) => sum + BigInt(line.amount), 0n);
  return (
    <>
      <PageHeader title={report.title} back={{ href: "/me/expenses", label: "申請" }} />
      <p className="mb-4 text-sm text-muted">
        {EXPENSE_REPORT_LABELS[report.status]}
        {report.approver?.name ? ` · 承認者 ${report.approver.name}` : ""}
      </p>
      {report.comment ? <p className="mb-4 break-words text-sm">{report.comment}</p> : null}
      <ReportControls
        id={id}
        canApprove={approval}
        canSubmit={draft && requester}
        canVoid={
          (requester && (draft || report.status === "pending")) ||
          (roleCanAccount && report.status === "payable")
        }
        summary={`${lines.length} 件 · ${formatYenDisplay(total)} 円`}
      />
      {settlementId ? (
        <p className="mb-4">
          <Link
            className="font-semibold underline"
            href={`/me/expenses/settlements/${settlementId}/pdf`}
          >
            精算書を保存
          </Link>
        </p>
      ) : null}
      <section className="mb-5">
        <h2 className="mb-2 font-semibold">明細</h2>
        <ul className="divide-y divide-border border-y border-border">
          {lines.map((line, index) => (
            <li key={index} className="flex flex-wrap justify-between gap-2 py-3">
              <div className="min-w-0 break-words">
                <div className="text-sm text-muted">
                  {line.spentOn} · {line.itemName}
                </div>
                <p>{line.description}</p>
                {line.transport ? (
                  <p className="text-sm text-muted">
                    {line.transport.departure} → {line.transport.arrival} ·{" "}
                    {line.transport.direction === "round_trip" ? "往復" : "片道"}
                  </p>
                ) : null}
                {line.documentId ? (
                  <Link
                    className="text-sm underline"
                    href={`/me/expenses/${id}/receipt/${line.documentId}`}
                  >
                    証憑を開く
                  </Link>
                ) : null}
              </div>
              <span className="text-sm">{formatYenDisplay(BigInt(line.amount))} 円</span>
            </li>
          ))}
        </ul>
      </section>
      {roleCanAccount && report.claims.length ? (
        <details className="mb-5">
          <summary className="cursor-pointer font-semibold">経理の詳細</summary>
          <ul>
            {report.claims.map((claim) => (
              <li key={claim.id} className="py-1 text-sm">
                仕訳 {claim.journalEntry.no} · {claim.account.name} · {claim.taxCategory.name}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {canEdit ? (
        <details className="mb-5" open={draft || undefined}>
          <summary className="mb-3 cursor-pointer font-semibold">明細を編集</summary>
          <ReportEditor
            key={report.updatedAt.toISOString()}
            today={todayInJapan()}
            report={{ ...report, lines }}
            recent={recent}
            types={types.map(({ id, name, description, isActive, problem, transportDefault }) => ({
              id,
              name,
              description,
              available: isActive && !problem,
              transportDefault,
            }))}
          />
        </details>
      ) : null}
      <section>
        <h2 className="mb-2 font-semibold">承認の記録</h2>
        <ol className="space-y-2">
          {expenseReportHistory(report.history).map(({ action, at, by, reason }, index) => (
            <li key={index} className="break-words text-sm">
              <strong>{action}</strong> · {by} ·{" "}
              {new Date(at).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" })}
              {reason ? <p>{reason}</p> : null}
            </li>
          ))}
        </ol>
      </section>
    </>
  );
}
