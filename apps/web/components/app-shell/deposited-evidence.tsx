"use client";

import Link from "next/link";
import { DiscardDocumentButton } from "@/app/(app)/documents/_components/discard-document";
import { formatDate, formatYenDisplay } from "@/lib/format";
import type { CompleteResponse } from "@/lib/documents/api-types";
import type { ReadingSummary } from "@/lib/documents/reading-wait";
import { useReadingStates } from "@/lib/documents/use-reading-states";
import { depositedRecordHref } from "@/lib/record-queue";
import { ButtonLink } from "@/components/ui/button";
import { useBooks } from "./books-context";

export type DepositedFile = {
  id: string;
  name: string;
  items?: CompleteResponse["items"];
  /** The same file was stored before: offered only once it is known to be unrecorded. */
  duplicate?: boolean;
  /** `false` for what an expense is not recorded from (明細書の CSV). */
  expense?: boolean;
};

export function depositedFile(
  file: File,
  result: { outcome: string; documentId: string; items?: CompleteResponse["items"] },
): DepositedFile {
  return {
    id: result.documentId,
    name: file.name,
    items: result.items,
    duplicate: result.outcome === "duplicate",
    expense: file.type !== "text/csv" && !/\.csv$/i.test(file.name),
  };
}

/** Appends `file` unless the same document is already listed. */
export function addDeposited(files: DepositedFile[], file: DepositedFile): DepositedFile[] {
  return files.some(({ id }) => id === file.id) ? files : [...files, file];
}

function statusText(
  file: DepositedFile,
  summary: ReadingSummary | undefined,
  timedOut: boolean,
): string {
  if (file.expense === false) return "保存済み";
  const reading = summary ? summary.state === "reading" : file.items?.reading || file.duplicate;
  if (reading) return timedOut ? "読み取りに時間がかかっています。手で入力できます" : "読み取り中";
  if (summary && !summary.recordable) return "記録済み";
  if (summary?.state === "manual" || !summary) return "手で入力が必要";
  return (
    [
      summary.date ? formatDate(summary.date) : null,
      summary.amount ? `${formatYenDisplay(BigInt(summary.amount))} 円` : null,
      summary.partnerName,
    ]
      .filter(Boolean)
      .join(" · ") || "手で入力が必要"
  );
}

export function DepositedEvidence({
  files,
  onNavigate,
  onDiscarded,
  saving = false,
}: {
  /** More files are being sent: going on waits for them. */
  saving?: boolean;
  files: readonly DepositedFile[];
  onNavigate?: () => void;
  /** The photo was cancelled (13 §4.2): the caller takes it off the list. */
  onDiscarded: (id: string) => void;
}) {
  const books = useBooks();
  const { summaries, timedOut } = useReadingStates(
    files.filter((file) => file.expense !== false).map(({ id }) => id),
  );
  if (files.length === 0) return null;
  const targets = files.filter((file) => {
    if (file.expense === false) return false;
    const recordable = summaries.get(file.id)?.recordable;
    return file.duplicate ? recordable === true : recordable !== false;
  });
  return (
    <div className="space-y-2 px-2 py-3">
      <p className="text-sm font-bold" role="status">
        {files.length} 枚を預けました
      </p>
      <ul className="divide-y divide-border text-sm">
        {files.map((file) => (
          <li key={file.id} className="flex min-h-11 items-center justify-between gap-2 py-1.5">
            <span className="min-w-0 break-all">
              <Link
                href={
                  books ? `/documents/${file.id}?origin=actions` : `/api/documents/${file.id}/file`
                }
                onClick={onNavigate}
                className="underline underline-offset-4"
              >
                {file.name}
              </Link>
              <span className="ml-2 text-xs text-muted" aria-live="polite">
                {statusText(file, summaries.get(file.id), timedOut)}
              </span>
            </span>
            {summaries.get(file.id)?.staged ? (
              <DiscardDocumentButton
                documentId={file.id}
                onDiscarded={() => onDiscarded(file.id)}
              />
            ) : null}
          </li>
        ))}
      </ul>
      {books && targets.length && !saving ? (
        <ButtonLink
          href={depositedRecordHref(targets.map(({ id }) => id))}
          onClick={onNavigate}
          variant="primary"
          className="min-h-11 w-full"
        >
          確認して記録
        </ButtonLink>
      ) : null}
    </div>
  );
}
