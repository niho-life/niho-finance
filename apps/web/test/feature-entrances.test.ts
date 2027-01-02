import {
  COMPANY_FEATURES,
  featureRecord,
  type CompanyFeatureKey,
  requiredFeature,
} from "@niho-finance/db";
import { describe, expect, it } from "vitest";
import { expenseQueueLinks } from "@/app/(app)/expenses/_components/expense-queue-nav";
import { expenseQueueFilters } from "@/app/(app)/expenses/_lib/queue";
import { expenseDocumentTabs } from "@/app/(app)/expenses/_components/expense-document-tabs";
import { payrollSections } from "@/app/(app)/payroll/_components/payroll-header";
import { cashflowViews } from "@/app/(app)/reports/_components/cashflow-view-tabs";
import { featureSettings } from "@/app/(app)/settings/feature-settings";
import { DESKTOP_CREATE_ITEMS, PHONE_CREATE_ITEMS } from "@/components/app-shell/create-menu";
import {
  itemsInUse,
  MORE_GROUPS,
  NAV_ITEMS,
  selfServiceItems,
} from "@/components/app-shell/nav-items";
import { features as registry } from "@/features";
import { routeOwner } from "@/lib/feature-route";
import { scheduledJobs } from "@/lib/jobs/schedule";
import {
  entranceUrls,
  featureEntrances,
  matchesEntrance,
  pageLinks,
  retainedLink,
} from "../scripts/feature-entrances";

const emptyCounts = { due: 0, overdue: 0, claims: 0, recorded: 0, missingEvidence: 0, all: 0 };

function visibleLinks(key: CompanyFeatureKey, enabled: boolean) {
  const features = featureRecord("key", (feature) => feature.key === key && enabled);
  const current = COMPANY_FEATURES.find((feature) => feature.key === key);
  if (current) {
    const required = requiredFeature(current);
    if (required) features[required.key] = true;
  }
  const payroll = payrollSections(features, true);
  const expenses = expenseQueueLinks({
    features,
    filters: expenseQueueFilters({}),
    counts: emptyCounts,
    contractCount: 0,
  });
  return {
    nav: itemsInUse(NAV_ITEMS, features).map(({ href }) => href),
    more: itemsInUse(MORE_GROUPS, features).flatMap(({ items }) => items.map(({ href }) => href)),
    personal: selfServiceItems({
      ...features,
      hasEmployee: true,
      payrollOnly: false,
      hasYearEndRequest: false,
      payslips: features.payroll,
    }).map(({ href }) => href),
    settings: [
      ...Object.values(featureSettings(features, true)),
      ...(features.workflow ? ["/settings/request-forms"] : []),
    ],
    queues: expenses.queues.map(({ href }) => href),
    tabs: [
      ...(features.dealProfit ? ["/customers/orders"] : []),
      ...(features.hours ? [routeOwner("customers/hours", registry)!.customerTab!.href] : []),
      expenses.contracts,
      ...expenseDocumentTabs("payments", features.payables).map(([, , href]) => href),
      ...payroll.sections.map(({ href }) => href),
      ...(payroll.showPayroll ? ["/payroll/settings"] : []),
      ...cashflowViews("actual", features.planning).map(
        ({ value }) => `/reports/cashflow?view=${value}`,
      ),
    ],
  };
}

describe("使う機能の入口", () => {
  it("契約書のファイルとCSVは同じ機能に属する", () => {
    for (const path of [
      "files/prepare",
      "files/upload",
      "files/complete",
      "[id]/file",
      "[id]/end",
      "[id]/image/[image]",
    ])
      expect(routeOwner("library/" + path + "/route.ts", registry)).toBe(
        routeOwner("library/page.tsx", registry),
      );
    expect(routeOwner("contracts/[id]/files/[documentId]/route.ts", registry)).toBe(
      routeOwner("contracts/export/route.ts", registry),
    );
  });
  it("稟議・届出だけを使うときに本人の申請を表示する", () => {
    const access = {
      workflow: true,
      expenseRequests: false,
      hasEmployee: false,
      hasYearEndRequest: false,
      payrollOnly: false,
      payslips: false,
      attendance: false,
    };
    const visible = (options: typeof access) =>
      selfServiceItems(options).some((item) => item.href === "/me/requests");
    expect(visible(access)).toBe(true);
    expect(visible({ ...access, expenseRequests: true })).toBe(false);
    expect(visible({ ...access, payrollOnly: true })).toBe(false);
    expect(routeOwner("me/requests/export/route.ts", registry)).toBe(
      routeOwner("(app)/settings/request-forms/page.tsx", registry),
    );
  });
  it("週・月の工数と全員の報告は工数の機能に属する", () => {
    expect(routeOwner("me/hours/page.tsx", registry)).toBe(
      routeOwner("customers/hours/page.tsx", registry),
    );
    expect(routeOwner("customers/hours/export/route.ts", registry)).toBe(
      routeOwner("customers/hours/page.tsx", registry),
    );
  });
  it("顧客の配下は最も長く一致する機能が持つ", () => {
    expect(routeOwner("customers/deals/page.tsx", registry)?.dealProfit).toBeUndefined();
    expect(routeOwner("customers/deals/[id]/page.tsx", registry)?.dealProfit).toBeDefined();
    expect(routeOwner("customers/profit/actions.ts", registry)?.dealProfit?.DealList).toBeDefined();
    expect(routeOwner("customers/profit", registry)?.customerTab?.key).toBe("orders");
  });
  for (const { key, label } of COMPANY_FEATURES) {
    const row = featureEntrances[key];
    it(`${label}の入口は入で表示し、切で隠す`, () => {
      const on = visibleLinks(key, true);
      const off = visibleLinks(key, false);
      function check(
        href: string | undefined,
        shown: readonly (string | null)[],
        hidden: readonly (string | null)[],
      ) {
        if (!href) return;
        expect(shown).toContain(href);
        expect(hidden).not.toContain(href);
      }
      check(row.nav, on.nav, off.nav);
      for (const href of row.more ?? []) check(href, on.more, off.more);
      check(row.personal, on.personal, off.personal);
      check(row.settings, on.settings, off.settings);
      for (const href of row.queues ?? []) check(href, on.queues, off.queues);
      for (const href of row.tabs ?? []) {
        expect(on.tabs).toContain(href);
        expect(off.tabs).not.toContain(href);
      }
      for (const item of [...DESKTOP_CREATE_ITEMS, ...PHONE_CREATE_ITEMS]) {
        if (item.kind === "link") expect(entranceUrls(row).has(item.href)).toBe(false);
      }
    });
  }

  it("切でも件数がある支払予定・期日超過・立替の未払は残す", () => {
    const { queues, contracts } = expenseQueueLinks({
      features: { payables: false, expenseRequests: false },
      filters: expenseQueueFilters({}),
      counts: { ...emptyCounts, due: 1, overdue: 1, claims: 1 },
      contractCount: 1,
    });
    const links = queues.map(({ href }) => href);
    for (const row of Object.values(featureEntrances)) {
      for (const href of row.queues ?? []) expect(links).toContain(href);
    }
    expect(contracts).toBeNull();
  });

  it("管理者専用の設定は経理には出さない", () => {
    const settings = featureSettings(
      { chatNotifications: true, externalApi: true, expenseRequests: true, preapproval: true },
      false,
    );
    expect(settings.chatNotifications).toBeNull();
    expect(settings.externalApi).toBeNull();
  });

  it("検査表のジョブは定期実行の一覧にある", () => {
    const routes = scheduledJobs().map(({ route }) => route);
    for (const { jobs } of Object.values(featureEntrances)) {
      for (const job of jobs ?? []) expect(routes).toContain(job);
    }
  });

  it("戻り先の例外は同じ画面の新規作成や設定には及ばない", () => {
    const row = featureEntrances.expenseRequests;
    expect(retainedLink(row, "/me/expenses", "/me/expenses/example")).toBe(true);
    expect(retainedLink(row, "/me/expenses?new=1", "/me/expenses/example")).toBe(false);
    expect(retainedLink(row, "/me/expenses", "/me/onboarding")).toBe(false);
    expect(retainedLink(row, "/me/expenses?new=1", "/me/preapprovals/example")).toBe(true);
    expect(retainedLink(row, "/settings/expense-items", "/settings")).toBe(false);
  });

  it("巡回では実際のリンクだけを読み、期間などの条件が付いてもタブを見分ける", () => {
    const links = pageLinks(`<link href="/sales"><script>const x = '<a href="/payroll">'</script>
      <a href="/reports/cashflow?fy=1&amp;view=plan">計画</a><a href='/sales?queue=receivable'>入金待ち</a>`);
    expect([...links]).toEqual(["/reports/cashflow?fy=1&view=plan", "/sales?queue=receivable"]);
    expect(matchesEntrance([...links][0]!, "/reports/cashflow?view=plan")).toBe(true);
    expect(matchesEntrance([...links][1]!, "/sales")).toBe(false);
  });
});
