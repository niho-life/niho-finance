import { extensionForMime, isPreviewableMime } from "@niho-finance/ledger";
import type { ReactNode } from "react";
import { formatByteSize } from "./list-query";

/**
 * プレビュー (13 §4): images in `<img>`, PDF in an `<iframe>`, other formats (HEIC, CSV) only as a
 * file. Under it: 「ファイルを開く」, the size and format. Identifiers and the reading model stay in
 * the collapsed 「保存・読み取り情報」 section.
 */
export function DocumentPreview({
  id,
  title,
  mime,
  byteSize,
  sha256,
  readModel,
  emailText,
  compact = false,
}: {
  id: string;
  title: string;
  mime: string;
  byteSize: number;
  sha256: string;
  readModel?: string | null;
  emailText?: string;
  compact?: boolean;
}) {
  const fileHref = `/api/documents/${id}/file`;
  const format = (extensionForMime(mime) ?? mime).toUpperCase();
  let preview: ReactNode;
  if (mime === "message/rfc822") {
    preview = emailText ? (
      <p className="max-h-[65vh] overflow-auto whitespace-pre-wrap break-all p-4 text-[13px]">
        {emailText}
      </p>
    ) : (
      <p className="p-4 text-[13px] text-muted">メール本文は原本ファイルで確認できます</p>
    );
  } else if (!isPreviewableMime(mime)) {
    preview = (
      <p className="px-4 py-10 text-center text-[14px] text-muted">
        この形式はプレビューできません
      </p>
    );
  } else if (mime === "application/pdf") {
    preview = (
      <iframe
        src={fileHref}
        title={`${title} のプレビュー`}
        className={
          compact
            ? "block h-[38dvh] w-full bg-surface"
            : "block h-[50vh] w-full bg-surface lg:h-[70vh]"
        }
      />
    );
  } else {
    preview = (
      // eslint-disable-next-line @next/next/no-img-element -- evidence is served as stored, never re-encoded
      <img
        src={fileHref}
        alt={`${title} のプレビュー`}
        className={`mx-auto block w-auto max-w-full object-contain ${compact ? "max-h-[38dvh]" : "max-h-[50vh] lg:max-h-[70vh]"}`}
      />
    );
  }
  return (
    <section aria-label="プレビュー" className="min-w-0">
      <div className="overflow-hidden rounded-card border border-border bg-surface-2">
        {preview}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px]">
        <a
          href={fileHref}
          target="_blank"
          rel="noopener"
          className="font-bold underline underline-offset-4"
        >
          {mime === "message/rfc822" ? "元のメールをダウンロード" : "ファイルを開く"}
        </a>
        <span className="num text-muted">
          {formatByteSize(byteSize)} · {format}
        </span>
      </div>
      {compact ? null : (
        <details className="mt-2 text-[12px] text-muted">
          <summary className="min-h-11 cursor-pointer py-3 font-medium focus-visible:rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
            保存・読み取り情報
          </summary>
          <dl className="mt-2 flex flex-col gap-1">
            <div className="min-w-0">
              <dt className="inline font-bold">SHA-256</dt>{" "}
              <dd className="inline">
                <code className="num break-all">{sha256}</code>
              </dd>
            </div>
            <div>
              <dt className="inline font-bold">証憑 ID</dt>{" "}
              <dd className="inline">
                <code className="num break-all">{id}</code>
              </dd>
            </div>
            {readModel ? (
              <div>
                <dt className="inline font-bold">読み取りモデル</dt>{" "}
                <dd className="inline">{readModel}</dd>
              </div>
            ) : null}
          </dl>
        </details>
      )}
    </section>
  );
}
