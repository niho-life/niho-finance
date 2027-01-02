import { vi } from "vitest";
import type { ActionItem } from "@niho-finance/db";
const state = vi.hoisted(() => ({
  flags: {
    attendance: false,
    paidLeave: false,
    books: false,
    payroll: false,
    customers: false,
    dealProfit: false,
    hours: false,
    invoicing: false,
    payables: false,
    expenseRequests: false,
    preapproval: false,
    workflow: false,
    contracts: false,
    library: false,
    calendar: false,
    ai: false,
    chatNotifications: true,
    externalApi: true,
  },
  item: {} as ActionItem,
}));
vi.mock("@/lib/data", () => ({
  db: () => ({
    journalEntry: { count: () => 1 },
    expenseItem: { count: () => 1 },
  }),
  loadNavigationFeatures: () => state.flags,
  loadCompanyFeatures: () => state.flags,
}));
vi.mock("@/lib/authz", async (original) => ({
  ...(await original<object>()),
  currentUser: () => ({
    name: "例",
    role: "owner",
    state: "registered",
    email: "a@example.invalid",
  }),
  payrollVisibility: () => ({ payrollDetail: true }),
}));
vi.mock("@/lib/shell", () => ({
  requireSetupReady: () => {},
  loadShell: () => ({ today: "2026-01-02" }),
}));
vi.mock("next/navigation", async (original) => ({
  ...(await original<object>()),
  useRouter: () => ({}),
  usePathname: () => "/",
}));
vi.mock("@/lib/actions", () => ({
  loadActions: () => ({
    total: 1,
    counts: { record: 0, deadline: 0, sales: 0, payment: 0, [state.item.category]: 1 },
    waiting: [],
    items: [state.item],
  }),
}));
vi.mock("@niho-finance/db", async (original) => ({
  ...(await original<object>()),
  getPrismaClient: () => ({}),
  getCompany: () => null,
  listFiscalYears: () => [],
  getChatSettings: () => ({}),
  countActiveIntegrations: () => 0,
  countUsers: () => ({ active: 1 }),
  getDefaultExpenseApprover: () => null,
  countOpenFeatureWork: () => ({}),
  getPreapprovalSettings: () => ({ enabled: false, threshold: null }),
}));

export { state };
