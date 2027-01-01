import type * as Db from "@niho-finance/db";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import EmployeePage from "@/app/(app)/payroll/employees/[id]/page";
import { TransferButton } from "@/app/(app)/payroll/_components/transfer-button";
import OnboardingPage from "@/app/(app)/payroll/employees/onboarding/page";
import EmployeesPage from "@/app/(app)/payroll/employees/page";
import { EmployeesTable } from "@/app/(app)/payroll/employees/employees-table";

const read = vi.hoisted(() => vi.fn());
vi.mock("@/lib/authz", () => ({ requirePageRole: vi.fn(), authorize: () => "reviewer" }));
vi.mock("@/lib/data", () => ({
  db: () => ({
    employee: { findUnique: () => null },
    calendarItem: {
      findMany: () => [
        {
          ruleKey: "payroll.leave.person.employment_insurance_loss",
          completedAt: new Date(),
          dueDate: new Date("2026-12-11"),
        },
      ],
    },
  }),
  loadCompanyFeatures: () => ({ segments: false }),
}));
vi.mock("@niho-finance/db", async (load) => ({
  ...(await load<typeof Db>()),
  loadEmployeeDetail: read,
  listEmployees: () => [{ ...employee, leftOn: "2026-11-30" }],
  listEmployeeProfileSummaries: () => [{ employeeId: employee.id, employmentType: "employee" }],
  listSegments: () => [],
  listOnboardingRequests: () => [],
  loadInitialLaborFilings: () => null,
  getPayrollSettings: () => ({ kenpoPrefecture: null }),
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(url);
  },
  notFound: () => {
    throw new Error("not found");
  },
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("@/app/(app)/payroll/_components/payroll-header", () => ({
  PayrollHeader: ({ actions }: { actions: React.ReactNode }) => actions,
}));
vi.mock("@/app/(app)/payroll/actions", () => ({}));
vi.mock("@/app/(app)/payroll/employees/onboarding/actions", () => ({}));
vi.mock("@/lib/env", () => ({ appEnv: () => ({ NIHO_FINANCE_MAIL: "log" }) }));
vi.mock("@/app/(app)/payroll/employees/profile-changes/actions", () => ({
  changeProfileAction: vi.fn(),
  searchEmployeeBankAction: vi.fn(),
}));

const employee = {
  id: "person",
  name: "架空 花子",
  kind: "employee" as const,
  hiredOn: "2026-04-01" as const,
  leftOn: null,
  isActive: true,
  birthDate: "1995-04-01",
  payType: "monthly" as const,
  unitPay: null,
  dailyWorkMinutes: null,
  shortTime: "regular",
  commuteMethod: "unset",
  commuteKm: 0,
  commuteFare: 0n,
  commuteToll: 0n,
  commuteParking: 0n,
  commuteDaily: false,
  basePay: 250000n,
  commuteAllowance: 10000n,
  socialInsured: false,
  insuredFrom: null,
  healthSmr: null,
  pensionSmr: null,
  employmentInsured: true,
  residentTax: 0n,
  taxColumn: "kou",
  dependents: 1,
};

it("支払が入のときだけ支給の種類に応じた振込を開く", () => {
  expect(renderToStaticMarkup(<TransferButton id="pay" payables={false} />)).toBe("");
  expect(renderToStaticMarkup(<TransferButton id="pay" payables />)).toContain(
    'href="/payables/transfers?run=pay"',
  );
  expect(renderToStaticMarkup(<TransferButton id="pay" payables bonus />)).toContain(
    'href="/payables/transfers?run=pay&amp;bonus=1"',
  );
});

it("退職の届出を先に出し、期限と完了を示す", async () => {
  const html = renderToStaticMarkup(
    await OnboardingPage({ searchParams: Promise.resolve({ employee: "person" }) }),
  );
  expect(html.indexOf("雇用保険 資格喪失届")).toBeLessThan(html.indexOf("雇用保険 資格取得届"));
  expect(html).toContain("2026/12/11");
  expect(html).toContain("完了");
  expect(html).not.toContain(">employee<");
  expect(html).not.toContain("期限 2026/12/10");
});

it.each([
  ["employee", "労働条件", "報酬の改定"],
  ["officer", "報酬の改定", "労働条件"],
])("%s の詳細では該当する節だけを出す", async (kind, visible, hidden) => {
  read.mockResolvedValueOnce({
    employee: { ...employee, kind },
    profile: { bankMasked: "末尾 42", addressMunicipality: "架空市" },
    notice: null,
    revision: null,
    onboarding: "imported",
    absences: [],
    allowances: [],
    remuneration: null,
    retirement: null,
    payments: [{ id: "run", month: "2026-06", grossPay: 260000n, netPay: 200000n }],
  });
  const html = renderToStaticMarkup(
    await EmployeePage({ params: Promise.resolve({ id: "person" }) }),
  );
  expect(html).toContain(visible);
  expect(html).not.toContain(hidden);
  expect(html).toContain("末尾 42");
  expect(html).not.toContain("セグメント");
  expect(html).toContain("/payroll/runs/run/payslips/person");
  expect(html).toContain("260,000");
  expect(html).toContain("退職を記録");
});

it("一覧は名前だけを詳細への入口にする", () => {
  const html = renderToStaticMarkup(
    <EmployeesTable
      employees={[{ ...employee, segment: "", unitPay: "", leftOn: "" }]}
      showSegments={false}
      pendingRequests={[]}
      linkableUsers={null}
      startAdding={false}
      gradeTool={{ available: false, reason: "未登録" }}
    />,
  );
  expect(html).toContain('href="/payroll/employees/person"');
  expect(html).not.toContain("編集");
});

it("旧リンクは一覧を読み込む前に詳細へ転送する", async () => {
  await expect(
    EmployeesPage({ searchParams: Promise.resolve({ employee: "person" }) }),
  ).rejects.toThrow("/payroll/employees/person");
});

it("存在しない人は 404 にする", async () => {
  read.mockResolvedValueOnce(null);
  await expect(EmployeePage({ params: Promise.resolve({ id: "missing" }) })).rejects.toThrow(
    "not found",
  );
});
