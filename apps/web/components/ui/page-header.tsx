import Link from "next/link";
import type { ReactNode } from "react";

export interface PageHeaderProps {
  title: ReactNode;
  /** Muted text next to the title (e.g. the month). */
  meta?: ReactNode;
  /** The parent page, e.g. 設定 for a settings section. */
  back?: { href: string; label: string };
  /** Primary operations of this page, such as creating or recording (05-ui-ux §4.1). */
  actions?: ReactNode;
}

export function PageHeader({ title, meta, back, actions }: PageHeaderProps) {
  return (
    <header className="mb-5 flex flex-wrap items-center gap-x-3 gap-y-2">
      <div className="flex min-w-[12rem] flex-1 flex-col gap-0.5">
        {back ? (
          <Link
            href={back.href}
            className="hit-target inline-flex w-fit max-w-full items-center gap-1 break-words text-[12px] max-md:min-h-11 max-md:min-w-11 font-bold text-muted hover:text-text"
          >
            <span aria-hidden="true">‹</span>
            {back.label}
          </Link>
        ) : null}
        <div className="flex flex-wrap items-baseline gap-x-3">
          <h1 className="min-w-0 break-words text-[20px] font-extrabold leading-tight">{title}</h1>
          {meta ? <span className="text-[13px] text-muted">{meta}</span> : null}
        </div>
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  );
}
