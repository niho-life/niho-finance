import type { DocumentListRow } from "@niho-finance/db";
import { DOCUMENT_GALLERY_STATUS_LABELS, DOCUMENT_KIND_LABELS } from "@niho-finance/ledger";
import Link from "next/link";
import { canThumbnail } from "@/lib/documents/thumbnail";
import { formatDate, formatYenDisplay } from "@/lib/format";
import { DocumentThumbnail } from "./document-thumbnail";
import { documentTitle } from "./list-query";

export function DocumentsGallery({ rows }: { rows: readonly DocumentListRow[] }) {
  return (
    <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-5">
      {rows.map((row) => {
        const title = documentTitle(row);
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
            <Link href={`/books/evidence/${row.id}`} className="block rounded-md">
              <DocumentThumbnail
                url={canThumbnail(row.mime) ? `/api/documents/${row.id}/thumbnail` : null}
                label={DOCUMENT_KIND_LABELS[row.kind]}
              />
              <span className="mt-2 block truncate text-[13px] font-bold" title={title}>
                {title}
              </span>
            </Link>
            <p className="truncate text-[12px] text-muted">{row.partnerName ?? "取引先未整理"}</p>
            <p className="num text-[12px]">
              {row.txnDate ? formatDate(row.txnDate) : "日付未整理"}
              {row.amount === null ? null : ` · ${formatYenDisplay(row.amount)} 円`}
            </p>
            {row.galleryStatus !== "recorded" ? (
              <p className="mt-1 truncate text-[12px] text-muted">
                {DOCUMENT_GALLERY_STATUS_LABELS[row.galleryStatus]}
              </p>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
