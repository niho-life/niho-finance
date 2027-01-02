// Requires features: payroll
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type * as Db from "@niho-finance/db";
import YearEndListPage from "@/app/(app)/payroll/year-end/page";
vi.mock("@/lib/authz", () => ({ requirePageRole: vi.fn() }));
vi.mock("@/lib/actor", () => ({ actor: () => "reviewer" }));
vi.mock("@/lib/data", () => ({
  db: () => ({}),
  loadCompanyFeatures: () => ({ yearEndSelfService: true }),
}));
vi.mock("@/app/(app)/payroll/_components/payroll-header", () => ({ PayrollHeader: () => null }));
vi.mock("@/app/(app)/payroll/year-end/intake-controls", () => ({
  YearEndIntakeControls: ({ people }: { people: { id: string }[] }) => (
    <span>{people.map((p) => p.id).join(",")}</span>
  ),
}));
vi.mock("@niho-finance/db", async (original) => ({
  ...(await original<typeof Db>()),
  pendingPriorYearEnd: () => 0,
  listYearEndSubmissions: () => [],
  getYearEndSettlementSetting: () => ({ label: "12 月" }),
  loadYearEnd: () => ({
    decemberRun: {},
    rows: ["架空 一郎", "架空 二郎"].map((name, i) => ({
      employee: { name, id: "person" + i, kind: "employee", taxColumn: "kou", isActive: true },
      notAdjustedReason: i ? "対象外の理由" : null,
      blockers: [],
      declaredDependents: null,
      result: { annualTax: 0n, withheld: 0n, settlement: { kind: "none", amount: 0n } },
    })),
  }),
}));
it("対象外はすべてに残り、依頼前と候補から外れる", async () => {
  const render = async (status: string) =>
    renderToStaticMarkup(
      await YearEndListPage({ searchParams: Promise.resolve({ year: "2026", status }) }),
    );
  const all = await render("all");
  expect(all).toContain("対象外の理由");
  expect(all).toContain("依頼前 1");
  expect(all).toContain(">person0</span>");
  expect(all).toContain(">—</span>");
  expect(await render("unrequested")).not.toContain("架空 二郎");
});
