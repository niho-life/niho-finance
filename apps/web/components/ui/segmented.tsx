import Link from "next/link";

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
    <nav aria-label={label} className="inline-flex rounded-lg bg-track p-0.5">
      {options.map((option) => (
        <Link
          key={option.label}
          href={option.href}
          aria-current={option.current ? "page" : undefined}
          onClick={option.onClick}
          className="inline-flex min-h-11 min-w-11 items-center justify-center whitespace-nowrap rounded-md px-3 text-sm font-bold text-muted hover:text-text aria-[current=page]:bg-surface aria-[current=page]:text-text md:min-h-9"
        >
          {option.label}
        </Link>
      ))}
    </nav>
  );
}
