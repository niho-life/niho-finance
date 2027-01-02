import Link from "next/link";

export function ReportSwitch({
  label,
  choices,
  showLabel,
}: {
  label: string;
  choices: readonly { label: string; href: string; current: boolean }[];
  showLabel?: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      {showLabel ? <span className="text-xs text-muted">{label}</span> : null}
      <nav
        aria-label={label}
        className="inline-flex max-w-full flex-wrap gap-0.5 rounded-[10px] bg-surface-2 p-[3px]"
      >
        {choices.map((choice) => (
          <Link
            key={choice.href}
            href={choice.href}
            aria-current={choice.current ? "page" : undefined}
            className="flex min-h-11 items-center rounded-[7px] px-2.5 py-1 text-[13px] whitespace-nowrap text-muted hover:text-text aria-[current=page]:bg-surface aria-[current=page]:font-semibold aria-[current=page]:text-text aria-[current=page]:shadow-sm"
          >
            {choice.label}
          </Link>
        ))}
      </nav>
    </div>
  );
}
