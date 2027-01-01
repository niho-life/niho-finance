import { payrollVisibility } from "@/lib/authz";
import { loadCompanyFeatures } from "@/lib/data";
import Link from "next/link";
import { PageHeader, type PageHeaderProps } from "@/components/ui/page-header";

import { features as declarations } from "@/features";
import { workforce } from "@/features/destinations";
export async function WorkforceHeader({
  section,
  ...header
}: PageHeaderProps & {
  section: string;
}) {
  return (
    <>
      <PageHeader {...header} />
      {await WorkforceNavigation({ section })}
    </>
  );
}

export async function WorkforceNavigation({ section }: { section: string }) {
  const [{ payrollDetail }, features] = await Promise.all([
    payrollVisibility(),
    loadCompanyFeatures(),
  ]);
  const { sections, showPayroll, payroll } = workforceSections(features, payrollDetail);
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
      {showPayroll && payroll && (
        <Link
          href={payroll.settings}
          aria-current={section === "settings" ? "page" : undefined}
          className="ml-auto min-h-11 px-1 min-[390px]:px-2.5 py-2.5 whitespace-nowrap text-sm font-bold text-muted hover:text-text"
        >
          設定
        </Link>
      )}
    </nav>
  );
}

export function workforceSections(
  features: { attendance: boolean; paidLeave: boolean; payroll: boolean },
  payrollDetail: boolean,
) {
  const payroll = declarations.find((feature) => feature.nav?.payroll)?.nav?.payroll;
  const showPayroll = features.payroll && payrollDetail && !!payroll;
  const sections = [
    ...(features.attendance
      ? [{ key: "attendance", href: workforce.attendance, label: "勤怠" }]
      : []),
    ...(features.paidLeave ? [{ key: "leave", href: workforce.paidLeave, label: "休暇" }] : []),
    ...(showPayroll ? (payroll?.sections ?? []) : []),
    ...(!features.payroll && (features.attendance || features.paidLeave)
      ? [{ key: "employees", href: workforce.employees, label: "従業員" }]
      : []),
  ];
  return { sections, showPayroll, payroll };
}
