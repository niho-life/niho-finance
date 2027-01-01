import Link from "next/link";
type SectionTab = { key: string; label: string; href: string };

export function SectionTabLinks({
  label,
  items,
  current,
  underline = false,
  compact = false,
}: {
  label: string;
  items: readonly SectionTab[];
  current: string;
  underline?: boolean;
  compact?: boolean;
}) {
  return (
    <nav
      aria-label={label}
      className={`-mx-4 mb-4 flex overflow-x-auto px-4 md:mx-0 md:px-0 ${underline ? "gap-1 border-b border-border" : "gap-2"}`}
    >
      {items.map((item) => {
        const active = item.key === current;
        return (
          <Link
            key={item.key}
            href={item.href}
            aria-current={active ? "page" : undefined}
            className={`flex min-h-11 min-w-11 shrink-0 items-center justify-center text-sm font-bold focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary ${
              underline
                ? `border-b-2 border-transparent ${compact ? "px-2 sm:px-3" : "px-3"} text-muted hover:text-text aria-[current=page]:border-text aria-[current=page]:text-text`
                : "rounded-full border border-border px-4 text-muted hover:border-border-2 hover:text-text aria-[current=page]:border-text aria-[current=page]:bg-track aria-[current=page]:text-text"
            }`}
          >
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}
