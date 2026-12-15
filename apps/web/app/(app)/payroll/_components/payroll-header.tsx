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
}: PageHeaderProps & { section: (typeof SECTIONS)[number]["key"] }) {
  return (
    <>
      <PageHeader {...header} />
      <nav aria-label="給与" className="mb-5 flex border-b border-border">
        {SECTIONS.map(({ key, href, label }) => (
          <Link
            key={key}
            href={href}
            aria-current={section === key ? "page" : undefined}
            className="relative -mb-px border-b-2 border-transparent px-4 py-2.5 text-sm font-bold text-muted hover:text-text aria-[current=page]:border-primary aria-[current=page]:text-primary-ink"
          >
            {label}
          </Link>
        ))}
      </nav>
    </>
  );
}
