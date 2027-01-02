import type { ReactNode } from "react";
import Link from "next/link";

export function HomeMetric({
  href,
  label,
  value,
  unit,
  detail,
}: {
  href: string;
  label: string;
  value: string;
  unit?: string | undefined;
  detail?: ReactNode;
}) {
  return (
    <Link
      href={href}
      className="block min-w-0 rounded-card border border-border bg-surface px-4 py-3 hover:bg-surface-2"
    >
      <span className="block text-sm font-bold text-muted">{label}</span>
      <span className="num block break-words text-[26px] leading-tight font-extrabold">
        {value}
        {unit ? <span className="ml-1 text-sm font-semibold text-muted">{unit}</span> : null}
      </span>
      {detail ? <span className="mt-0.5 block text-xs text-muted">{detail}</span> : null}
    </Link>
  );
}
