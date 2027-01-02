import { kindLabel, LibraryIcon } from "../view";

export interface VersionView {
  id: string;
  no: number;
  current: boolean;
  mime: string | null;
  /** How the browser shows it here; `null` when it has to be downloaded. */
  view: "image" | "pdf" | "text" | null;
}

export function fileUrl(itemId: string, version: VersionView, download = false) {
  const query = new URLSearchParams({
    ...(version.current ? {} : { version: version.id }),
    ...(download ? { download: "1" } : {}),
  });
  return `/library/${itemId}/file${query.size ? `?${query}` : ""}`;
}

export function Preview({
  itemId,
  name,
  version,
  note = "ダウンロードして開いてください",
}: {
  itemId: string;
  name: string;
  version: VersionView;
  note?: string;
}) {
  const file = fileUrl(itemId, version);
  if (version.view === "image")
    return (
      // eslint-disable-next-line @next/next/no-img-element -- a private file behind a signed URL
      <img
        src={file}
        alt={name}
        className="mx-auto max-h-[80dvh] max-w-full rounded-card border border-border"
      />
    );
  if (version.view)
    return (
      <iframe
        src={file}
        title={name}
        sandbox={version.view === "text" ? "" : undefined}
        className="h-[80dvh] w-full rounded-card border border-border bg-white max-md:h-[60dvh]"
      />
    );
  return (
    <div className="flex items-center gap-4 rounded-card border border-border px-5 py-8">
      <LibraryIcon kind="file" mime={version.mime} className="size-10" />
      <div className="min-w-0 text-sm">
        <p className="break-words font-bold">{kindLabel("file", version.mime)}</p>
        <p className="text-muted">{note}</p>
      </div>
    </div>
  );
}
