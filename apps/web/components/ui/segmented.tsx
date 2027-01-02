import Link from "next/link";

/** Shared look, for a switch whose choices are tabs rather than links. */
export const segmentedClass = "inline-flex rounded-lg bg-track p-0.5";
export const segmentClass =
  "inline-flex min-h-11 min-w-11 items-center justify-center whitespace-nowrap rounded-md px-3 text-sm font-bold text-muted hover:text-text aria-[current=page]:bg-surface aria-[current=page]:text-text aria-selected:bg-surface aria-selected:text-text md:min-h-9";

/** One control that switches what the same page shows; every choice is a link. */
export function Segmented({
  label,
  options,
}: {
  label: string;
  options: readonly {
    label: string;
    href: string;
    current: boolean;
    onClick?: () => void;
  }[];
}) {
  return (
    <nav aria-label={label} className={segmentedClass}>
      {options.map((option) => (
        <Link
          key={option.label}
          href={option.href}
          aria-current={option.current ? "page" : undefined}
          onClick={option.onClick}
          className={segmentClass}
        >
          {option.label}
        </Link>
      ))}
    </nav>
  );
}
