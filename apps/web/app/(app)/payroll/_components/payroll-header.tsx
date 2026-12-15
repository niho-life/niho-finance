import Link from "next/link";
import { PageHeader, type PageHeaderProps } from "@/components/ui/page-header";

const SECTIONS = [
  { key: "employees", href: "/payroll/employees", label: "従業員" },
  { key: "monthly", href: "/payroll", label: "毎月" },
  { key: "annual", href: "/payroll/annual", label: "年次" },
] as const;

export function PayrollHeader({
  section,
  ...header
}: PageHeaderProps & { section: (typeof SECTIONS)[number]["key"] | "settings" }) {
  return (
    <>
      <PageHeader {...header} />
      <nav aria-label="給与" className="mb-5 flex flex-wrap items-center border-b border-border">
        {SECTIONS.map(({ key, href, label }) => (
          <Link
            key={key}
            href={href}
            aria-current={section === key ? "page" : undefined}
            className="relative -mb-px border-b-2 border-transparent px-2.5 py-2.5 sm:px-4 text-sm font-bold text-muted hover:text-text aria-[current=page]:border-primary aria-[current=page]:text-primary-ink"
          >
            {label}
          </Link>
        ))}
        <Link
          href="/payroll/settings"
          aria-current={section === "settings" ? "page" : undefined}
          className="ml-auto px-2.5 py-2.5 text-sm font-bold text-muted hover:text-text"
        >
          設定
        </Link>
      </nav>
    </>
  );
}
