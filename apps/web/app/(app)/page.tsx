import { features } from "@/features";
import { redirect } from "next/navigation";
import { payrollVisibility } from "@/lib/authz";
import { itemsInUse, NAV_ITEMS } from "@/components/app-shell/nav-items";
import { DEADLINE_WINDOW_DAYS } from "@niho-finance/db";
import { daysBetween } from "@niho-finance/ledger";
import type { Metadata } from "next";
import { loadCompanyFeatures, loadNavigationFeatures } from "@/lib/data";
import { loadActions } from "@/lib/actions";
import { loadShell, requireSetupReady } from "@/lib/shell";
import { HomeMetric } from "./_home/home-metric";
export const metadata: Metadata = { title: "ホーム" };

export default async function HomePage() {
  await requireSetupReady();
  if (!features.some((feature) => feature.home)) {
    const flags = await loadNavigationFeatures();
    const items = itemsInUse(NAV_ITEMS, {
      ...flags,
      payroll: flags.payroll && (await payrollVisibility()).payrollDetail,
    });
    redirect(items.find((item) => !item.showCount)?.href ?? "/actions");
  }
  const [shell, { books }] = await Promise.all([loadShell(), loadCompanyFeatures()]);
  const { today } = shell;
  const actions = await loadActions(today);
  const dueSoon = actions.items.filter(({ dueDate }) => {
    if (!dueDate) return false;
    const days = daysBetween(today, dueDate);
    return days >= 0 && days <= DEADLINE_WINDOW_DAYS;
  }).length;
  const actionMetric = (
    <HomeMetric
      href="/actions"
      label="要対応"
      value={actions.total.toLocaleString("ja-JP")}
      unit="件"
      detail={`うち期限が 7 日以内 ${dueSoon.toLocaleString("ja-JP")} 件`}
    />
  );
  for (const feature of features) {
    const content = await feature.home?.({ shell, books, actions, actionMetric });
    if (content) return content;
  }
  redirect("/actions");
}
