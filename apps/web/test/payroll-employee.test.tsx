import type * as Db from "@niho-finance/db";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import EmployeePage from "@/app/(app)/payroll/employees/[id]/page";
import EmployeesPage from "@/app/(app)/payroll/employees/page";
import { EmployeesTable } from "@/app/(app)/payroll/employees/employees-table";

const read = vi.hoisted(() => vi.fn());
vi.mock("@/lib/authz", () => ({ requirePageRole: vi.fn(), authorize: () => "reviewer" }));
vi.mock("@/lib/data", () => ({
  db: () => ({ employee: { findUnique: () => null } }),
  loadCompanyFeatures: () => ({ segments: false }),
}));
vi.mock("@niho-finance/db", async (load) => ({
  ...(await load<typeof Db>()),
  loadEmployeeDetail: read,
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
vi.mock("@/app/(app)/payroll/actions", () => ({}));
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
