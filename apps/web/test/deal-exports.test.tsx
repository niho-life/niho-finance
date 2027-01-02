// @vitest-environment jsdom
// Requires features: customers deal-profit hours
import type * as Db from "@niho-finance/db";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vitest";
import { GET as profit } from "@/app/customers/profit/export/route";
import { GET as detail } from "@/app/customers/deals/[id]/export/route";
import { GET as hours } from "@/app/customers/hours/export/route";
import { Settings } from "@/app/customers/hours/settings/settings";
import { ToastProvider } from "@/components/ui/toast";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  audit: vi.fn(),
  features: vi.fn(),
  estimate: vi.fn(),
  list: vi.fn(),
  work: vi.fn(),
}));
vi.mock("@/lib/pdf/download", () => ({ textResponse: (csv: string) => new Response(csv) }));
vi.mock("@/lib/authz", () => ({
  authorizeRoute: mocks.auth,
  selfServiceIdentity: () => ({ id: "u", email: "owner@example.com" }),
}));
vi.mock("@/app/customers/hours/actions", () => ({ estimateAction: mocks.estimate }));
vi.mock("@/app/customers/actions", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({}) }));
const deal = {
  id: "a",
  title: "=1+1",
  customer: { name: "架空商事" },
  stage: "受注",
  assigneeId: "u",
  assignee: "担当",
  due: null,
  completedOn: null,
  ordered: true,
  order: 100n,
  sales: 60n,
  cost: 20n,
  gross: 40n,
  outstanding: 40n,
  purchase: 0n,
  forecastSales: 100n,
  forecastCost: 20n,
  forecast: 80n,
  labour: { cost: 10n, minutes: 30, missing: false },
};
vi.mock("@niho-finance/db", async (importOriginal) => ({
  ...(await importOriginal<typeof Db>()),
  getPrismaClient: () => ({}),
  getCompanyFeatures: mocks.features,
  recordExport: mocks.audit,
  listDealProfit: mocks.list,
  getDealProfit: () => ({
    deal,
    exempt: false,
    orders: [
      { orderedOn: new Date("2026-01-01"), title: deal.title, amount: 100n, taxAmount: 10n },
    ],
    items: [{ kind: "cost", occurredOn: new Date("2026-01-02"), description: "材料", amount: 10n }],
    rows: [
      { date: "2026-01-03", label: "請求書", purchase: false, status: "発行済み", sales: 60n },
      {
        date: "2026-01-04",
        label: "請求書",
        purchase: false,
        status: "下書き",
        sales: 0n,
        allocated: 500n,
      },
    ],
    labourMonths: [{ month: "2026-01", cost: 10n }],
  }),
  readWorkHours: mocks.work,
}));
mocks.work.mockReturnValue([
  {
    workDate: new Date("2026-01-01"),
    user: { name: "担当" },
    deal: { title: "試作", customer: deal.customer },
    minutes: 90,
    note: "@SUM(A1)",
  },
]);
const request = new Request(
  "https://example.com/export?month=2026-01&status=completed&assigneeId=a&q=試作&from=2026-01",
);
const params = { params: Promise.resolve({ id: "a" }) };
beforeEach(() => {
  vi.clearAllMocks();
  mocks.features.mockReturnValue({ dealProfit: true, hours: true });
  mocks.list.mockReturnValue({ deals: [deal], exempt: false });
});
it("各経路で権限と機能を先に確認する", async () => {
  for (const [run, role] of [
    [() => profit(request), "dealProfit"],
    [() => detail(request, params), "dealProfit"],
    [() => hours(request), "hours"],
  ] as const) {
    mocks.auth.mockReturnValueOnce(new Response(null, { status: 403 }));
    expect((await run()).status).toBe(403);
    expect(mocks.auth).toHaveBeenLastCalledWith(role, { registerFirstOwner: false });
    mocks.features.mockReturnValueOnce({});
    expect((await run()).status).toBe(404);
  }
  expect(mocks.audit).not.toHaveBeenCalled();
});
it("粗利の絞り込みと非表示列を引き継ぐ", async () => {
  const csv = await (await profit(request)).text();
  expect(mocks.list).toHaveBeenCalledWith(expect.anything(), {
    show: "completed",
    userId: "u",
    assigneeId: "a",
    q: "試作",
    from: "2026-01",
    to: "",
  });
  expect(csv).toContain(
    "顧客,案件,フェーズ,担当,納期,完了日,基準,受注額,売上,原価,うち人件費,粗利,粗利率（％）,受注残,発注残,見込みの売上,見込みの原価,見込みの粗利,工数（分）,時間単価なし",
  );
  expect(csv).toContain(`架空商事,"'=1+1",受注,担当,,,税抜,100,60,20,10,40,66.7,,,,,,30,`);
  expect(mocks.audit).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ kind: "deal-profit" }),
    { actor: "owner@example.com" },
  );
  mocks.features.mockReturnValue({ dealProfit: true, hours: false });
  expect(await (await profit(request)).text()).not.toMatch(/人件費|工数|時間単価/);
});
it("自分の担当のCSVは画面と同じ絞り込みを渡す", async () => {
  const csv = await (
    await profit(new Request("https://example.com/export?show=mine&assigneeId=v&q=試作"))
  ).text();
  expect(mocks.list).toHaveBeenCalledWith(expect.anything(), {
    show: "mine",
    userId: "u",
    assigneeId: "",
    q: "試作",
    from: "",
    to: "",
  });
  expect(csv).toContain("架空商事");
});
it("収支の額は画面の合計に一致し、下書きは参考額に分ける", async () => {
  const csv = await (await detail(request, params)).text();
  const [header, ...rows] = csv
    .trim()
    .split("\r\n")
    .map((line) => line.split(","));
  expect(header).toEqual([
    "区分",
    "日付",
    "種類",
    "番号",
    "件名",
    "取引先",
    "額",
    "状態",
    "参考額",
  ]);
  const total = (...kinds: string[]) =>
    rows.filter((r) => kinds.includes(r[0]!)).reduce((n, r) => n + BigInt(r[6] || 0), 0n);
  expect(total("受注")).toBe(deal.order);
  expect(total("売上")).toBe(deal.sales);
  expect(total("原価", "人件費")).toBe(deal.cost);
  expect(csv).toContain(",下書き,500");
  expect(mocks.audit).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ kind: "deal-detail", dealId: "a" }),
    expect.anything(),
  );
});
it("工数を分と時分で出し、メモの式を無害化する", async () => {
  const csv = await (await hours(request)).text();
  expect(csv).toContain("日付,人,区分,顧客,案件か業務,時間（分）,時間（H:MM）,メモ");
  expect(csv).toContain(`2026-01-01,担当,案件,架空商事,試作,90,1:30,"'@SUM(A1)"`);
  expect(mocks.audit).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ kind: "work-hours", from: "2026-01-01", to: "2026-01-31" }),
    expect.anything(),
  );
  expect((await hours(new Request("https://example.com/export?month=2026-13"))).status).toBe(400);
});
it("工数のCSVは月別の6か月と複数の絞り込みを引き継ぐ", async () => {
  await hours(
    new Request("https://example.com/export?month=2026-01&unit=month&user=a&user=b&deal=c&deal=d"),
  );
  expect(mocks.work).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({
      from: "2025-08-01",
      to: "2026-01-31",
      userIds: ["a", "b"],
      dealIds: ["c", "d"],
    }),
  );
});
it("給与から計算は権限と機能が揃ったときだけ表示し、確認前に額を入力する", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const show = (canSet: boolean, canEstimate: boolean) =>
    act(() =>
      root.render(
        <ToastProvider>
          <Settings
            data={{ owner: false, closed: null, categories: [], rates: [], canSet, canEstimate }}
          />
        </ToastProvider>,
      ),
    );
  const click = (label: string) =>
    act(async () => {
      [...host.querySelectorAll("button")].find((b) => b.textContent === label)!.click();
      await Promise.resolve();
    });
  try {
    show(false, false);
    expect(host.textContent).not.toContain("時間単価を追加");
    show(true, false);
    await click("時間単価を追加");
    expect(host.textContent).not.toContain("給与から計算");
    show(true, true);
    mocks.estimate.mockResolvedValue({
      ok: true,
      data: { rate: 3000n, people: 2, months: 3, excluded: 1 },
    });
    await click("給与から計算");
    expect(host.querySelector<HTMLInputElement>('[name="amount"]')?.value).toBe("3000");
    expect(host.textContent).toContain("直近 3 か月・2 人");
    expect(host.textContent).toContain("勤務時間の記録が無い 1 人");
    expect(host.textContent).toContain("給与が推測できます");
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
