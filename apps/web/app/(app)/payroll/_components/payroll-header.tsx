import { WorkforceHeader, workforceSections } from "@/components/attendance/workforce-header";
import type { PageHeaderProps } from "@/components/ui/page-header";
export async function PayrollHeader(
  props: PageHeaderProps & {
    section: "employees" | "monthly" | "annual" | "settings" | "attendance" | "leave";
  },
) {
  return WorkforceHeader(props);
}
export function payrollSections(
  features: { attendance: boolean; paidLeave: boolean; payroll: boolean },
  payrollDetail: boolean,
) {
  const { sections, showPayroll } = workforceSections(features, payrollDetail);
  return { sections, showPayroll };
}
