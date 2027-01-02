import { LIBRARY_READ_LABELS, type ReadScope } from "@niho-finance/db/library-rules";
import Link from "next/link";
import type { ReactNode } from "react";

export type LibraryKind = "folder" | "file" | "link" | "doc" | "sheet";

/** A row of the list as the browser gets it: the dates and sizes are already text. */
export interface LibraryRowView {
  id: string;
  kind: LibraryKind;
  name: string;
  note: string;
  url: string | null;
  mime: string | null;
  size: string;
  updated: string;
  /** 「管理者と経理」「5 人」; `null` when everyone sees it. */
  restricted: string | null;
  canEdit: boolean;
  canCopy: boolean;
  canSetAccess: boolean;
  revision: number;
  /** The visible folders above it, for a search result. */
  place: string;
  /** Where a document holds the searched words. */
  excerpt: string;
}

export function libraryUrl(id: string | null, query: Record<string, string> = {}) {
  const path = id ? `/library/${id}` : "/library";
  const search = new URLSearchParams(Object.entries(query).filter(([, value]) => value));
  return search.size ? `${path}?${search}` : path;
}

export function fileSize(bytes: number | null) {
  if (bytes === null) return "";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes >= 1024 ** 3) return `${Number((bytes / 1024 ** 3).toFixed(1))} GB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function hostOf(url: string) {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

export function accessLabel({ read, people }: { read: ReadScope; people: number }) {
  if (read === "all") return null;
  return read === "people" ? `${people} 人` : LIBRARY_READ_LABELS[read];
}

const SHAPES = {
  folder: (
    <path d="M3 6.5A1.5 1.5 0 0 1 4.5 5H9l2 2.5h8.5A1.5 1.5 0 0 1 21 9v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18z" />
  ),
  link: (
    <path d="M10 14a4 4 0 0 0 5.7 0l3-3A4 4 0 0 0 13 5.3l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3A4 4 0 0 0 11 18.7l1-1" />
  ),
  file: <path d="M6 3h8l4 4v14H6zM14 3v4h4" />,
  text: <path d="M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 15.5h6" />,
  sheet: <path d="M4 5h16v14H4zM4 10h16M4 14.5h16M10 10v9" />,
  image: <path d="M4 5h16v14H4zM4 16l4.5-4.5 4 4 2.5-2.5 5 5M15 9.2h.01" />,
  slides: <path d="M4 4h16v11H4zM12 15v5M8.5 20h7" />,
} satisfies Record<string, ReactNode>;

function shapeOf(kind: LibraryKind, mime: string | null): keyof typeof SHAPES {
  if (kind === "doc") return "text";
  if (kind !== "file" || !mime) return kind;
  if (mime.startsWith("image/")) return "image";
  if (/spreadsheet|ms-excel|csv/.test(mime)) return "sheet";
  if (/presentation|powerpoint/.test(mime)) return "slides";
  return /word|pdf|text/.test(mime) ? "text" : "file";
}

const FORMATS: readonly [RegExp, string][] = [
  [/pdf/, "PDF"],
  [/word/, "Word"],
  [/spreadsheet|ms-excel/, "Excel"],
  [/presentation|powerpoint/, "PowerPoint"],
  [/csv/, "CSV"],
  [/markdown/, "Markdown"],
  [/^text/, "テキスト"],
  [/^image/, "写真"],
  [/zip/, "ZIP"],
];

export function kindLabel(kind: LibraryKind, mime: string | null) {
  if (kind === "doc") return "文書";
  if (kind === "sheet") return "表";
  if (kind === "folder") return "フォルダ";
  if (kind === "link") return "リンク";
  return FORMATS.find(([pattern]) => mime && pattern.test(mime))?.[1] ?? "ファイル";
}

export function LibraryIcon({
  kind,
  mime = null,
  className = "size-5",
}: {
  kind: LibraryKind;
  mime?: string | null;
  className?: string;
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      role="img"
      aria-label={kindLabel(kind, mime)}
      className={`shrink-0 ${kind === "folder" ? "text-primary" : "text-muted"} ${className}`}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {SHAPES[shapeOf(kind, mime)]}
    </svg>
  );
}

export function Due({ due, overdue }: { due: string | null; overdue: boolean }) {
  if (!due) return null;
  return (
    <span
      className={`num whitespace-nowrap text-[12px] ${overdue ? "font-bold text-danger" : "text-muted"}`}
    >
      期限 {due}
    </span>
  );
}

export function Restricted({ label }: { label: string }) {
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap text-[12px] text-muted">
      <svg
        viewBox="0 0 24 24"
        aria-hidden="true"
        className="size-3.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
      >
        <path d="M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3" />
      </svg>
      <span className="sr-only">閲覧権限: </span>
      {label}
    </span>
  );
}

export function NameLink({
  row,
  detail,
  excerpt,
}: {
  row: Pick<LibraryRowView, "id" | "kind" | "name" | "mime" | "url">;
  /** Under the name: where it is, or when it changed. */
  detail?: string;
  excerpt?: string;
}) {
  const under = [row.url ? hostOf(row.url) : "", detail].filter(Boolean).join(" · ");
  const body = (
    <>
      <LibraryIcon kind={row.kind} mime={row.mime} />
      <span className="min-w-0">
        <span className="block break-words font-bold">{row.name}</span>
        {under ? (
          <span className="block truncate text-[12px] font-normal text-muted">{under}</span>
        ) : null}
        {excerpt ? (
          <span className="line-clamp-2 text-[12px] font-normal text-muted">{excerpt}</span>
        ) : null}
      </span>
    </>
  );
  const className = "flex min-h-10 items-center gap-3 hover:text-primary-ink max-md:min-h-11";
  return row.url ? (
    <a href={row.url} target="_blank" rel="noreferrer" className={className}>
      {body}
    </a>
  ) : (
    <Link href={libraryUrl(row.id)} className={className}>
      {body}
    </Link>
  );
}
