import type { DocumentListRow } from "@niho-finance/db";
import { DOCUMENT_GALLERY_STATUS_LABELS, DOCUMENT_KIND_LABELS } from "@niho-finance/ledger";
import Link from "next/link";
import { canThumbnail } from "@/lib/documents/thumbnail";
import { formatDate, formatYenDisplay } from "@/lib/format";
import { DocumentThumbnail } from "./document-thumbnail";
import { documentTitle } from "./list-query";

export function DocumentsGallery({
  rows,
  previewHref,
}: {
  rows: readonly DocumentListRow[];
  previewHref: (id: string) => string;
}) {
  return (
    <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-5">
      {rows.map((row) => {
        const title = row.partnerName ?? documentTitle(row);
        const status = DOCUMENT_GALLERY_STATUS_LABELS[row.galleryStatus];
        return (
          <li
            key={row.id}
            className="relative min-w-0 rounded-card border border-border bg-surface p-2"
          >
            <label className="absolute top-2 right-2 z-10 grid size-8 cursor-pointer place-items-center rounded-md border border-border bg-surface">
              <input
                type="checkbox"
                name="documentId"
                value={row.id}
                className="size-6"
                aria-label={`${title} を選ぶ`}
              />
            </label>
            <Link href={previewHref(row.id)} scroll={false} className="block rounded-md">
              <div className="relative">
                <DocumentThumbnail
                  url={canThumbnail(row.mime) ? `/api/documents/${row.id}/thumbnail` : null}
                  label={DOCUMENT_KIND_LABELS[row.kind]}
                />
                {row.galleryStatus !== "recorded" ? (
                  <span className="absolute top-1.5 left-1.5 rounded border border-border bg-surface px-1.5 py-0.5 text-[11px] font-semibold">
                    {status}
                  </span>
                ) : null}
              </div>
              <span className="mt-2 block truncate text-[13px] font-bold" title={title}>
                {title}
              </span>
              <span className="flex flex-wrap items-baseline justify-between gap-x-1 text-[12px]">
                <span className="text-muted">
                  {row.txnDate ? formatDate(row.txnDate) : "日付未整理"} ·{" "}
                  {DOCUMENT_KIND_LABELS[row.kind]}
                </span>
                <span className="num font-semibold">
                  {row.amount === null ? "—" : formatYenDisplay(row.amount)}
                </span>
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
