// Requires features: books invoicing expenses attendance payroll
import type * as OwnDeclaration from "../lib/own/declaration";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { enabledFeatures } from "../../../packages/db/src/company-features";
import Home from "@/app/(app)/page";
import Settings from "@/app/(app)/settings/page";
import More from "@/app/(app)/more/page";
import { SetupProgressBar } from "@/app/setup/_components/progress";
import {
  NAV_ITEMS,
  BOTTOM_TAB_ITEMS,
  VIEWER_NAV_ITEMS,
  itemsInUse,
} from "@/components/app-shell/nav-items";

vi.mock("@/lib/own/declaration", async (original) => ({
  ...(await original<typeof OwnDeclaration>()),
  release: () => undefined,
}));
const state = vi.hoisted(() => ({ books: true }));
vi.mock("@/lib/data", () => ({
  db: () => ({
    workflowForm: { count: () => 3 },
    expenseItem: { count: () => 3 },
    journalEntry: { count: () => 7 },
  }),
  loadNavigationFeatures: () => ({
    ...enabledFeatures(null),
    books: state.books,
    attendance: true,
    paidLeave: true,
  }),
  loadCompanyFeatures: () => ({
    ...enabledFeatures(null),
    books: state.books,
    attendance: true,
    paidLeave: true,
    chatNotifications: true,
    externalApi: true,
    preapproval: true,
    workflow: true,
    contracts: true,
  }),
}));
vi.mock("@/lib/authz", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  currentUser: () => ({
    state: "registered",
    role: "owner",
    name: "例",
    email: "a@example.invalid",
  }),
  payrollVisibility: () => ({ payrollDetail: true }),
}));
vi.mock("@/lib/shell", () => ({
  requireSetupReady: () => {},
  loadShell: () => ({ today: "2026-01-01", companyName: "例", fiscalYearNo: 1 }),
}));
vi.mock("@/lib/actions", () => ({ loadActions: () => ({ total: 0, items: [] }) }));
vi.mock("@/app/(app)/_components/first-month-guide", () => ({
  FirstMonthGuide: () => <div>案内</div>,
}));
vi.mock("@niho-finance/db", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getSettingsSummary: () => ({
    companyName: "例",
    fiscalYear: null,
    counts: { accounts: 1, taxCategories: 2, wallets: 3, partners: 4, segments: 5, memoTags: 6 },
  }),
  countActiveRules: () => 1,
  countActiveEntryTemplates: () => 2,
  getRecordsPolicy: () => ({}),
  countUsers: () => ({ active: 3 }),
  countActiveRecurringItems: () => 4,
  getDefaultExpenseApprover: () => null,
  getPreapprovalSettings: () => ({ threshold: null }),
  loadHandover: () => null,
  getChatSettings: () => ({}),
  countActiveIntegrations: () => 1,
  loadReportSource: () => ({ wallets: [], entries: [], fiscalYears: [] }),
}));
describe("本体の画面", () => {
  for (const books of [true, false])
    it(books ? "帳簿あり" : "帳簿なし", async () => {
      state.books = books;
      const features = {
        books,
        contracts: true,
        attendance: true,
        paidLeave: true,
        payroll: true,
        invoicing: true,
      };
      const progress = {
        booksOff: !books,
        done: {
          company: true,
          fiscal_year: false,
          accounts: false,
          wallets: false,
          opening: false,
        },
        skipped: { wallets: false, opening: false },
        current: "fiscal_year" as const,
        ready: false,
      };
      expect({
        nav: itemsInUse(NAV_ITEMS, features),
        viewer: itemsInUse(VIEWER_NAV_ITEMS, features),
        tabs: BOTTOM_TAB_ITEMS,
        settings: renderToStaticMarkup(await Settings()),
        more: renderToStaticMarkup(await More()),
        home: renderToStaticMarkup(await Home()),
        setup: renderToStaticMarkup(<SetupProgressBar current="fiscal_year" progress={progress} />),
      }).toMatchSnapshot();
    });
});
