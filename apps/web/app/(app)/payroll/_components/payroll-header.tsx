import { payrollVisibility } from "@/lib/authz";
import { loadCompanyFeatures } from "@/lib/data";
import Link from "next/link";
import { PageHeader, type PageHeaderProps } from "@/components/ui/page-header";

const SECTIONS = [
  { key: "employees", href: "/payroll/employees", label: "従業員" },
  { key: "monthly", href: "/payroll", label: "毎月" },
  { key: "annual", href: "/payroll/annual", label: "年次" },
] as const;

export async function PayrollHeader({
  section,
  ...header
}: PageHeaderProps & {
  section: (typeof SECTIONS)[number]["key"] | "settings" | "attendance" | "leave";
}) {
  return (
    <>
      <PageHeader {...header} />
      {await PayrollNavigation({ section })}
    </>
  );
}

export async function PayrollNavigation({
  section,
}: {
  section: (typeof SECTIONS)[number]["key"] | "settings" | "attendance" | "leave";
}) {
  const [{ payrollDetail }, features] = await Promise.all([
    payrollVisibility(),
    loadCompanyFeatures(),
  ]);
  const { sections, showPayroll } = payrollSections(features, payrollDetail);
  if (sections.length < 2) return null;

  return (
    <nav
      aria-label={sections.map((s) => s.label).join("・")}
      className="mb-5 flex items-center border-b border-border"
    >
      {sections.map(({ key, href, label }) => (
        <Link
          key={key}
          href={href}
          aria-current={section === key ? "page" : undefined}
          className="relative -mb-px border-b-2 border-transparent min-h-11 px-1 min-[390px]:px-2.5 py-2.5 whitespace-nowrap sm:px-4 text-sm font-bold text-muted hover:text-text aria-[current=page]:border-primary aria-[current=page]:text-primary-ink"
        >
          {label}
        </Link>
      ))}
      {showPayroll && (
        <Link
          href="/payroll/settings"
          aria-current={section === "settings" ? "page" : undefined}
          className="ml-auto min-h-11 px-1 min-[390px]:px-2.5 py-2.5 whitespace-nowrap text-sm font-bold text-muted hover:text-text"
        >
          設定
        </Link>
      )}
    </nav>
  );
}

export function payrollSections(
  features: { attendance: boolean; paidLeave: boolean; payroll: boolean },
  payrollDetail: boolean,
) {
  const showPayroll = features.payroll && payrollDetail;
  const sections = [
    ...(features.attendance ? [{ key: "attendance", href: "/attendance", label: "勤怠" }] : []),
    ...(features.paidLeave ? [{ key: "leave", href: "/leave", label: "休暇" }] : []),
    ...(showPayroll ? SECTIONS : []),
    ...(!features.payroll && (features.attendance || features.paidLeave)
      ? [{ key: "employees", href: "/employees", label: "従業員" }]
      : []),
  ];
  return { sections, showPayroll };
}
