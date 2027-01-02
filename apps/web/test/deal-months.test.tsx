// Requires features: customers
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type * as Db from "@niho-finance/db";
import DealsPage from "@/app/customers/deals/page";
import { GET } from "@/app/customers/export/route";
import { changeDealMonthAction, undoDealMonthAction } from "@/app/customers/actions";

const mocks = vi.hoisted(() => ({
  owner: false,
  enabled: false,
  cookie: "month",
  auth: vi.fn(),
  audit: vi.fn(),
  save: vi.fn(),
  read: vi.fn(),
  csv: vi.fn(),
}));
vi.mock("next/headers", () => ({ cookies: () => ({ get: () => ({ value: mocks.cookie }) }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({}) }));
vi.mock("@/features", () => ({
  features: [{ routes: ["customers/profit"], dealProfit: { DealList: () => null } }],
}));
vi.mock("@/lib/authz", () => ({
  requirePageRole: vi.fn(),
  authorizeRoute: mocks.auth,
  authorizeAction: vi.fn(),
  selfServiceIdentity: () => ({ email: "owner@example.com" }),
}));
vi.mock("@/lib/data", () => ({ db: () => ({}) }));
vi.mock("@/app/customers/data", () => ({
  customerData: () => ({
    prisma: {},
    context: {
      owner: mocks.owner,
      profit: mocks.enabled ? { prefix: "/customers/deals/" } : null,
      today: "2027-01-15",
      handlers: [],
      tabs: [],
      states: { open: "進行中", hold: "保留", won: "受注", lost: "失注" },
    },
  }),
}));
vi.mock("@niho-finance/db", async (original) => ({
  ...(await original<typeof Db>()),
  getPrismaClient: () => ({}),
  getCompanyFeatures: () => ({ customers: true }),
  listDealStages: () => [],
  listDealCustomers: () => ({ rows: [], more: false }),
  listDeals: () => [],
  listDealsByMonth: mocks.read,
  customerExport: mocks.csv,
  recordExport: mocks.audit,
  runInTransaction: (_db: unknown, fn: (tx: unknown) => unknown) => fn({}),
  changeDealMonth: mocks.save,
}));

it("表示を切り替えても担当を保ち、月ごとは失注を進行中として扱う", async () => {
  mocks.read.mockReturnValue([]);
  const render = async (view?: string) =>
    renderToStaticMarkup(
      await DealsPage({
        searchParams: Promise.resolve({ view, kind: "lost", assigneeId: "u" }),
      }),
    );
  const off = await render();
  expect(off).toContain("この条件の案件はありません");
  expect(off).not.toMatch(/一覧|失注|決まった月|月ごとの案件を書き出す/);
  expect(off).toContain("view=stage&amp;assigneeId=u");
  expect(mocks.read).toHaveBeenCalledWith(
    {},
    { kind: "open", assigneeId: "u", today: "2027-01-15", limit: 50 },
  );
  expect(await render("stage")).toContain("view=month&amp;assigneeId=u");
  mocks.enabled = true;
  mocks.owner = true;
  const on = await render("month");
  expect(on).toContain("view=list&amp;assigneeId=u");
  expect(on).toContain("月ごとの案件を書き出す");
  expect(on).toContain("kind=deals&amp;view=month&amp;status=open&amp;assigneeId=u");
  expect(on).not.toMatch(/利益|原価|粗利|現預金|人件費|工数/);
  expect(await render("stage")).not.toContain("月ごとの案件を書き出す");
});

it("書き出しは管理者だけに許可し、絞り込みと件数を記録する", async () => {
  const request = new Request(
    "https://example.com/customers/export?kind=deals&view=month&status=hold&assigneeId=u",
  );
  mocks.auth.mockReturnValueOnce(new Response(null, { status: 403 }));
  expect((await GET(request)).status).toBe(403);
  expect(mocks.auth).toHaveBeenCalledWith("owner", { registerFirstOwner: false });
  expect(mocks.csv).not.toHaveBeenCalled();
  expect(mocks.audit).not.toHaveBeenCalled();
  mocks.csv.mockReturnValue({ csv: "\uFEFF月", count: 2 });
  expect((await GET(request)).status).toBe(200);
  expect(mocks.csv).toHaveBeenCalledWith({}, "deals", { kind: "hold", assigneeId: "u" });
  expect(mocks.audit).toHaveBeenCalledWith(
    {},
    { kind: "deals", count: 2, format: "csv", encoding: "utf8" },
    { actor: "owner@example.com" },
  );
});

it("保存は月末、取り消しは元の日付を使う", async () => {
  const form = new FormData();
  form.set("id", "d");
  form.set("expectedRevision", "2");
  form.set("month", "2028-02");
  mocks.save.mockReturnValue({ revision: 3 });
  expect(await changeDealMonthAction(form)).toMatchObject({
    ok: true,
    data: { revision: 3, expectedOn: "2028-02-29" },
  });
  form.set("month", "2028-13");
  expect(await changeDealMonthAction(form)).toMatchObject({ ok: false });
  form.set("month", "");
  expect(await changeDealMonthAction(form)).toMatchObject({ ok: true, data: { expectedOn: null } });
  form.set("expectedRevision", "3");
  form.set("expectedOn", "2028-01-10");
  expect(await undoDealMonthAction(form)).toMatchObject({ ok: true });
  expect(mocks.save).toHaveBeenLastCalledWith(
    {},
    { id: "d", expectedRevision: 3, expectedOn: "2028-01-10" },
    { actor: "owner@example.com" },
  );
});
