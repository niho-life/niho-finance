import { requirePageRole } from "@/lib/authz";
import {
  listYearEndSubmissions,
  loadYearEnd,
  previewYearEnd,
  reviewYearEndSubmission,
  SettingsError,
  type YearEndPreview,
} from "@niho-finance/db";
import { PayrollTableMissingError } from "@niho-finance/payroll";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PayrollHeader } from "../../../_components/payroll-header";
import { db } from "@/lib/data";
import { actor } from "@/lib/actor";
import { YearEndReviewControls } from "../../intake-controls";
import { TABLE_MISSING_HINT, TAX_COLUMN_LABELS, WORKER_KIND_LABELS } from "../../../_lib/labels";
import {
  declarationDraftOf,
  toYearEndPreviewView,
  yearEndOptions,
} from "../../../_lib/year-end-views";
import { yearEndPermissions } from "../../../_lib/year-end-permissions";
import { YearEndForm } from "./year-end-form";

export const metadata: Metadata = { title: "年末調整" };

/**
 * 年末調整 of one person and year (22-payroll §11.5): the declaration's form, every step of the
 * calculation, 「年末調整を確定」 and the link to 源泉徴収簿. A confirmed one is shown read only.
 */
export default async function YearEndEmployeePage({
  params,
}: {
  params: Promise<{ year: string; employeeId: string }>;
}) {
  await requirePageRole("payroll");
  const { year: yearText, employeeId } = await params;
  if (!/^\d{4}$/.test(yearText)) notFound();
  const year = Number(yearText);
  const back = { href: `/payroll/year-end?year=${year}`, label: "年末調整" };
  const prisma = await db();
  const submission = await reviewYearEndSubmission(prisma, year, employeeId, await actor());
  let preview: YearEndPreview;
  try {
    preview = await previewYearEnd(
      prisma,
      year,
      employeeId,
      submission?.status === "submitted" && submission.declaration
        ? { declaration: submission.declaration }
        : {},
    );
  } catch (error) {
    if (error instanceof SettingsError) notFound();
    if (error instanceof PayrollTableMissingError) {
      return (
        <>
          <PayrollHeader section="annual" title="年末調整" meta={`${year} 年分`} back={back} />
          <p
            role="alert"
            className="rounded-lg bg-danger-soft px-3.5 py-2.5 text-[14px] text-danger"
          >
            {error.message}。{TABLE_MISSING_HINT}
          </p>
        </>
      );
    }
    throw error;
  }
  const { employee } = preview;
  const permissions = yearEndPermissions({
    confirmed: preview.confirmed !== null,
    submissionStatus: submission?.status,
    returnRequested: Boolean(submission?.returnRequestedAt),
  });
  const ledgerHref = `/payroll/year-end/${year}/${employee.id}/ledger`;
  const saved = preview.declaration ? declarationDraftOf(preview.declaration.declaration) : null;
  const [overview, requests] = await Promise.all([
    loadYearEnd(prisma, year),
    listYearEndSubmissions(prisma, year),
  ]);
  const accepted = new Set(
    requests.filter(({ status }) => status === "accepted").map(({ employeeId }) => employeeId),
  );
  const totals = overview.rows
    .filter((row) => accepted.has(row.employee.id) && row.result.eligible)
    .reduce(
      (sum, row) => {
        sum.count += 1;
        if (row.result.difference < 0n) {
          sum.refunds += 1;
          sum.refundAmount -= row.result.difference;
        }
        if (row.result.difference > 0n) {
          sum.collections += 1;
          sum.collectionAmount += row.result.difference;
        }
        return sum;
      },
      { count: 0, refunds: 0, refundAmount: 0n, collections: 0, collectionAmount: 0n },
    );

  return (
    <>
      <PayrollHeader
        section="annual"
        title={`${employee.name}さんの年末調整`}
        meta={`${year} 年分 · ${WORKER_KIND_LABELS[employee.kind]} · ${TAX_COLUMN_LABELS[preview.taxColumn]}${
          preview.confirmed ? " · 確定済み" : ""
        }`}
        back={back}
      />
      {submission ? (
        <section className="mb-4 space-y-3 border-y border-border py-3">
          <h2 className="font-bold">本人の提出と証明書</h2>
          {submission.selfReview ? <p className="text-sm font-semibold">本人の申告</p> : null}
          {submission.status === "returned" && submission.returnReason ? (
            <p className="text-sm">差戻し · {submission.returnReason}</p>
          ) : null}
          {submission.files.length ? (
            <ul className="space-y-1 text-sm">
              {submission.files.map(({ id, category }, index) => (
                <li key={id}>
                  <a
                    className="underline"
                    target="_blank"
                    rel="noreferrer"
                    href={`/payroll/year-end/${year}/${employeeId}/files/${id}`}
                  >
                    {(
                      {
                        life: "生命保険料",
                        earthquake: "地震保険料",
                        social: "社会保険料",
                        mutual: "小規模企業共済等掛金",
                        housing: "住宅ローン",
                        previous: "前職の源泉徴収票",
                      } as Record<string, string>
                    )[category] ?? "証明書"}{" "}
                    {index + 1} を開く
                  </a>
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}
      <YearEndForm
        key={
          preview.confirmed?.id ??
          preview.totals.runs.map((row) => row.runId + "-" + (row.version ?? 0)).join(":")
        }
        year={year}
        employeeId={employee.id}
        employeeName={employee.name}
        initialDraft={declarationDraftOf(
          preview.confirmed?.input.declaration ?? preview.usedDeclaration,
        )}
        savedDraft={saved}
        initialView={toYearEndPreviewView(preview)}
        options={yearEndOptions(preview.birthDates)}
        readOnly={permissions.declarationReadOnly}
        canConfirmYearEnd={permissions.canConfirmYearEnd}
        settlementSummary={totals}
        ledgerHref={ledgerHref}
      />
      {submission?.status === "submitted" ||
      (submission?.status === "accepted" && submission.returnRequestedAt) ? (
        <YearEndReviewControls
          id={submission.id}
          revision={submission.revision}
          returnRequest={Boolean(submission.returnRequestedAt)}
        />
      ) : null}
    </>
  );
}
