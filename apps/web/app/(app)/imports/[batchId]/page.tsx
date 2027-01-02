import { findImportBatchDocument, getImportBatch } from "@niho-finance/db";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { ButtonLink } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { db } from "@/lib/data";
import { formatDate, formatDateTime } from "@/lib/format";
import { CancelImport } from "../_components/cancel-import";
import { FailuresTable, WarningsList } from "../_components/results";
import { importErrorMessage, importSourceLabel } from "../_lib/format";

export const metadata: Metadata = { title: "取込の結果" };

function Item({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[96px_minmax(0,1fr)] gap-3 border-b border-border py-2 last:border-b-0 md:grid-cols-[128px_minmax(0,1fr)]">
      <dt className="text-[12px] font-bold text-muted">{label}</dt>
      <dd className="min-w-0 break-words text-[14px]">{children}</dd>
    </div>
  );
}

/** 取込の結果 (12-imports §1.3): the summary, why a sync failed, the failed rows and the warnings. */
export default async function ImportBatchPage({ params }: PageProps<"/imports/[batchId]">) {
  const { batchId } = await params;
  const prisma = await db();
  const batch = await getImportBatch(prisma, batchId);
  if (!batch) notFound();
  // The CSV kept as evidence (S6): the batch's file as a 明細書 document.
  const evidence = batch.source === "csv" ? await findImportBatchDocument(prisma, batchId) : null;
  const period =
    batch.periodFrom && batch.periodTo
      ? `${formatDate(batch.periodFrom)} – ${formatDate(batch.periodTo)}`
      : "—";

  return (
    <>
      <PageHeader
        title="取込の結果"
        meta={`${batch.walletName} · ${formatDateTime(batch.executedAt)}`}
        back={{ href: "/imports", label: "明細の取込" }}
      />
      {batch.error ? (
        <p className="mb-4 rounded-lg bg-danger-soft px-3.5 py-2.5 text-[14px] text-danger">
          同期できませんでした。{importErrorMessage(batch.error)}
        </p>
      ) : null}
      <dl className="mb-6 max-w-2xl">
        <Item label="口座">{batch.walletName}</Item>
        <Item label="元">{importSourceLabel(batch)}</Item>
        {batch.source === "csv" ? (
          <Item label="ファイル名">{batch.originalName ?? "—"}</Item>
        ) : null}
        {evidence ? (
          <Item label="証憑">
            <Link
              href={`/documents/${evidence.id}`}
              className="font-semibold underline underline-offset-4"
            >
              {evidence.originalName ?? "明細書"}
            </Link>
          </Item>
        ) : null}
        <Item label={batch.source === "csv" ? "期間" : "取得した期間"}>
          <span className="num">{period}</span>
        </Item>
        <Item label="日時">
          <span className="num">{formatDateTime(batch.executedAt)}</span>
        </Item>
        <Item label="件数">
          <span className="num">
            新規 {batch.importedCount} 件・重複 {batch.duplicateCount} 件・失敗 {batch.failedCount}{" "}
            件
          </span>
        </Item>
        <Item label="状態">
          {batch.cancelledAt ? (
            "取消済み"
          ) : batch.error ? (
            <span className="font-bold text-danger">失敗</span>
          ) : (
            "完了"
          )}
        </Item>
      </dl>
      {batch.failures.length > 0 ? (
        <section aria-labelledby="batch-failures" className="mb-6">
          <h2 id="batch-failures" className="mb-1 text-[15px] font-extrabold">
            失敗した行
          </h2>
          <p className="mb-2 text-[12px] text-muted">
            これらの行は明細になっていません。元のファイルを直すか、手入力で登録してください。
          </p>
          <FailuresTable failures={batch.failures} />
        </section>
      ) : null}
      {batch.warnings.length > 0 ? (
        <section aria-labelledby="batch-warnings" className="mb-6">
          <h2 id="batch-warnings" className="mb-2 text-[15px] font-extrabold">
            警告
          </h2>
          <WarningsList warnings={batch.warnings} />
        </section>
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        {batch.importedCount > 0 && !batch.cancelledAt ? (
          <ButtonLink
            href={`/actions/statements?batch=${encodeURIComponent(batch.id)}`}
            variant="primary"
          >
            取り込んだ明細を開く
          </ButtonLink>
        ) : null}
        {batch.source === "csv" && !batch.cancelledAt ? (
          batch.blockers.length ? (
            batch.blockers.map(({ status, count }) => (
              <Link
                key={status}
                className="underline underline-offset-4"
                href={`${status === "pending" ? "/actions" : ""}/statements?batch=${encodeURIComponent(batch.id)}&status=${status}`}
              >
                {
                  {
                    pending: "未処理・照合記録",
                    ignored: "無視・照合記録",
                    registered: "登録済み",
                    transfer: "振替",
                  }[status]
                }{" "}
                {count} 件を確認する
              </Link>
            ))
          ) : (
            <CancelImport id={batch.id} count={batch.importedCount} />
          )
        ) : null}
      </div>
    </>
  );
}
