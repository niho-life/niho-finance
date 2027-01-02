import Link from "next/link";
import { Fragment } from "react";
import { libraryUrl } from "./view";

/** 資料 › 総務 › 規程. Only folders the reader may open. */
export function LibraryTrail({ path }: { path: readonly { id: string; name: string }[] }) {
  return (
    <nav aria-label="フォルダの道筋" className="mb-1">
      <ol className="flex flex-wrap items-center gap-x-1 text-[13px] text-muted">
        {[{ id: null, name: "資料" }, ...path].map(({ id, name }, index) => (
          <Fragment key={id ?? "top"}>
            {index ? (
              <li aria-hidden="true" className="text-muted-2">
                ›
              </li>
            ) : null}
            <li className="min-w-0">
              <Link
                href={libraryUrl(id)}
                className="inline-flex min-h-8 max-w-[14rem] items-center truncate font-bold hover:text-text max-md:min-h-11"
              >
                {name}
              </Link>
            </li>
          </Fragment>
        ))}
      </ol>
    </nav>
  );
}
