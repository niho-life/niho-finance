import Link from "next/link";
import { Due, LibraryIcon, libraryUrl, type LibraryKind } from "./view";

/** 確認待ち: what the one on the screen was asked to confirm (40-library §11). */
export function LibraryWaiting({
  rows,
}: {
  rows: readonly {
    id: string;
    kind: LibraryKind;
    name: string;
    due: string | null;
    overdue: boolean;
  }[];
}) {
  return (
    <section
      aria-labelledby="library-waiting"
      className="mb-5 rounded-card border border-border px-4 pb-1 pt-3"
    >
      <h2 id="library-waiting" className="flex items-baseline gap-2 text-[15px] font-bold">
        確認待ち
        <span className="num text-[12px] font-normal text-muted">{rows.length} 件</span>
      </h2>
      <ul className="divide-y divide-border">
        {rows.map((row) => (
          <li key={row.id}>
            <Link
              href={libraryUrl(row.id)}
              className="flex min-h-11 items-center gap-3 py-2 text-[14px] hover:text-primary-ink"
            >
              <LibraryIcon kind={row.kind} />
              <span className="min-w-0 flex-1 break-words font-bold">{row.name}</span>
              <Due due={row.due} overdue={row.overdue} />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
