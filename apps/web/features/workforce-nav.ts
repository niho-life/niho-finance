import type { NavItem, NavFeatures, MoreGroup } from "@/components/app-shell/nav-paths";
import { workforce } from "./destinations";
const PAYROLL: NavItem = {
  key: "payroll",
  label: "給与",
  href: workforce.payroll,
  feature: "payroll",
};
function resolve<T extends NavItem | MoreGroup>(item: T, features: NavFeatures): readonly T[] {
  const { attendance, payroll, paidLeave } = features;
  if (!attendance && !payroll && !paidLeave) return [];
  const label = attendance
    ? payroll
      ? "勤怠・給与"
      : "勤怠"
    : payroll
      ? paidLeave
        ? "給与・休暇"
        : "給与"
      : "休暇";
  const paths = [
    attendance && workforce.attendance,
    payroll && workforce.payroll,
    paidLeave && workforce.paidLeave,
    !payroll && workforce.employees,
  ].filter((path) => !!path);
  const [href, ...match] = paths;
  const summary = [
    attendance && "勤務の確認",
    paidLeave && "休暇の付与と取得",
    payroll && "給与の記録と支払",
  ]
    .filter(Boolean)
    .join("、");
  return [
    {
      ...item,
      label,
      ...("items" in item ? { items: [{ label, href, summary }] } : { href, match }),
    },
  ];
}

export const workforceNav = {
  resolve,
  main: [PAYROLL],
  more: {
    key: "payroll",
    feature: "payroll",
    label: "給与",
    items: [{ label: "給与", href: workforce.payroll, summary: "給与の記録と支払" }],
  },
} as const;
