// @vitest-environment jsdom
// Requires features: books
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import {
  buildCashPlan,
  csvText,
  type CashPlanMovement,
  type FiscalLanding as Landing,
} from "@niho-finance/reports";
import type * as Db from "@niho-finance/db";
import type * as Navigation from "next/navigation";
import { redirect } from "next/navigation";
import { previewCashPlanImport } from "@niho-finance/db";
import { BOOK, FY1 } from "../../../packages/reports/test/fixtures/book";
import { FiscalLanding } from "@/app/(app)/reports/_components/fiscal-landing";
import { FreezeBudget } from "@/app/(app)/reports/_components/freeze-budget";
import {
  freezeBudgetAction,
  previewBudgetAction,
} from "@/app/(app)/reports/cashflow/budget-actions";
import { cashPlanOutput } from "@/app/(app)/reports/_lib/export";
import { cashPlanViewRows, type Plan } from "@/app/(app)/reports/_lib/cash-plan-view";
import { landingDifference } from "@/app/(app)/reports/_lib/fiscal-landing";
import { FiscalLandingMetric } from "@/app/(app)/_home/fiscal-landing-metric";
import { booksHome } from "@/features/books-home";
import { renderPdf } from "@/lib/pdf/render";
import { ToastProvider } from "@/components/ui/toast";

const mocks = vi.hoisted(() => ({
  features: vi.fn(),
  user: vi.fn(),
  load: vi.fn(),
  source: vi.fn(),
  preview: vi.fn(),
  freeze: vi.fn(),
  log: vi.fn(),
  save: vi.fn(),
}));
vi.mock("@niho-finance/db", async (importOriginal) => ({
  ...(await importOriginal<typeof Db>()),
  getPrismaClient: () => ({}),
  loadCashPlan: mocks.load,
  previewBudget: mocks.preview,
  freezeBudget: mocks.freeze,
  loadReportSource: mocks.source,
  listCalendarItems: () => [],
  loadFrozenBudget: () => [],
}));
vi.mock("../../../packages/db/src/reports-query", () => ({ loadReportSource: () => BOOK }));
vi.mock("@/lib/authz", () => ({
  currentUser: mocks.user,
  authorizeAction: () => null,
  payrollVisibility: () => ({ payrollDetail: false }),
}));
vi.mock("@/lib/data", () => ({ db: () => ({}), loadCompanyFeatures: mocks.features }));
vi.mock("@/lib/books-guard", () => ({ requireBooks: () => undefined }));
vi.mock("@/lib/actor", () => ({ actor: () => "example" }));
vi.mock("@/lib/log", () => ({ logEvent: mocks.log }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof Navigation>()),
  useRouter: () => ({ refresh: vi.fn() }),
}));
vi.mock("@/app/(app)/reports/cashflow/plan-actions", () => ({
  saveCashPlanLineAction: mocks.save,
}));
vi.mock("@/app/(app)/_components/first-month-guide", () => ({ FirstMonthGuide: () => null }));

const landing: Landing = {
  fiscalYear: { no: 3, endDate: FY1.endDate },
  state: "ready",
  beforeConsumptionTax: true,
  booked: { sales: 0n, profit: 0n },
  sales: {
    certain: 11_500_000n,
    withProspects: 12_000_000n,
    comparison: { kind: "budget", from: null, amount: 11_000_000n },
  },
  profit: {
    certain: -100_000n,
    withProspects: 400_000n,
    comparison: { kind: "budget", from: null, amount: -100_000n },
  },
  cash: {
    certain: 1_000_000n,
    withProspects: 1_500_000n,
    comparison: { kind: "previous", from: null, amount: 1_500_000n },
  },
  uncovered: [
    { accountId: "ads", name: "広告宣伝費", average: 32_000n },
    { accountId: "rent", name: "地代家賃", average: 50_000n },
  ],
};
const today = "2027-01-15";
const view = buildCashPlan("2027-01-01", today, 1_000_000n, [], new Map());
const data: Plan = {
  landing,
  view,
  certainView: view,
  prospectView: buildCashPlan("2027-01-01", today, 1_500_000n, [], new Map()),
  today,
  source: BOOK,
  opening: 1_000_000n,
  hasProspects: true,
  suppressed: [],
  contractOverlap: [],
  planId: null,
  revision: 0,
  undated: { count: 0, amount: 0n, cost: 0n },
  prospectsWithoutDate: { count: 0, amount: 0n },
  excludedReceipts: { count: 3, amount: 120_000n },
  recurringInvoiceOverlap: [],
  lines: [],
  overlaps: {},
  insuranceSettingsMissing: false,
  start: "2027-01-01",
  end: "2027-12-31",
};
const props = {
  data,
  editable: true,
  invoicing: true,
  customerDetail: true,
  choices: {
    accounts: [{ id: "ads", name: "広告宣伝費" }],
    partners: [],
    segments: [],
    showSegments: false,
  },
};
beforeEach(() => {
  vi.clearAllMocks();
  mocks.features.mockReturnValue({ planning: true, customers: true });
  mocks.user.mockReturnValue({ state: "registered", role: "accountant" });
  mocks.source.mockReturnValue(BOOK);
  mocks.load.mockResolvedValue(data);
  mocks.preview.mockResolvedValue({ signature: "test", sales: "1", expense: "0", profit: "1" });
});
it("着地の3項目と商談、予算・前期の差、消費税と入金を表示する", () => {
  const html = renderToStaticMarkup(<FiscalLanding {...props} />);
  expect(html).toContain("第 3 期・2027/03 まで");
  for (const label of [
    "売上",
    "利益（税引前）",
    "期末の現預金",
    "11,500,000",
    "−100,000",
    "1,000,000",
    "商談中も入れると 12,000,000 円",
    "予算との差 +500,000 円",
    "予算との差 0 円",
    "前の期との差 −500,000 円",
    "消費税の納付を引く前",
    "入っていない入金 3 件・120,000 円",
  ])
    expect(html).toContain(label);
  expect(html).toContain("text-danger");
  expect(html).toContain("予定に入っていない費用 2 件・月平均 82,000 円");
  expect(html).toContain("広告宣伝費を予定に足す");
  expect(renderToStaticMarkup(<FiscalLanding {...props} editable={false} />)).not.toContain(
    "予定に足す",
  );
});
it("期末の現預金は商談の選択ごとに表の期末月と一致する", () => {
  for (const selected of [data.certainView, data.prospectView]) {
    const index = selected.columns.findIndex(
      (column) => column.key === landing.fiscalYear.endDate.slice(0, 7),
    );
    const closing = cashPlanViewRows(selected, "cash").find((row) => row.key === "closing");
    expect(closing?.values[index]).toBe(
      selected === data.certainView ? landing.cash.certain : landing.cash.withProspects,
    );
  }
});

it("帳簿開始直後は未登録のリンクだけを出す", () => {
  const starting = { ...data, landing: { ...landing, state: "starting" as const } };
  const movement: CashPlanMovement = {
    key: "order",
    layer: "order",
    name: "受注",
    profitMonth: null,
    cashMonth: null,
    accountId: null,
    profit: 0n,
    amount: 0n,
    segmentId: null,
    assumptionId: null,
  };
  const show = (movements: CashPlanMovement[]) =>
    renderToStaticMarkup(
      <FiscalLanding {...props} data={{ ...starting, certainView: { ...view, movements } }} />,
    );
  const html = show([movement]);
  expect(html).toContain("先に次を登録しておくと");
  expect(html).toContain("/sales?type=recurring");
  expect(html).toContain("/settings/recurring");
  expect(html).not.toContain("/customers/deals");
  expect(html).not.toContain("<dl");
  const complete = show([
    movement,
    { ...movement, layer: "recurring" },
    { ...movement, key: "recurring:rent" },
  ]);
  expect(complete).not.toContain("先に次を");
  expect(complete).not.toContain("href=");
  expect(
    renderToStaticMarkup(
      <FiscalLanding {...props} data={starting} invoicing={false} customerDetail={false} />,
    ),
  ).not.toContain("/sales");
  expect(cashPlanOutput(starting, "cash", false).csv().flat()).not.toContain("今期の着地");
});
it("着地を含むCSVをそのまま貼り付けて手入力の行を取り込める", async () => {
  const line: Plan["lines"][number] = {
    id: "a",
    name: "架空の予定",
    direction: "out",
    kind: "contract",
    amount: 32000n,
    startMonth: "2027-01",
    endMonth: null,
    growthYen: 0n,
    growthBps: 0,
    timing: 0,
    accountId: null,
    partnerId: null,
    segmentId: null,
    counterparty: null,
    insured: false,
    updatedAt: new Date("2027-01-01"),
  };
  const output = cashPlanOutput({ ...data, lines: [line] }, "cash", false);
  const csv = output.csv();
  expect(csv.slice(1, 8)).toEqual([
    ["今期の着地", "第 3 期・2027/03 まで"],
    ["項目", "確かな分", "商談中も入れた分", "比べる額", "差"],
    ["売上（予算）", 11500000n, 12000000n, 11000000n, 500000n],
    ["利益（税引前）（予算）", -100000n, 400000n, -100000n, 0n],
    ["期末の現預金（前の期）", 1000000n, 1500000n, 1500000n, -500000n],
    ["利益は消費税の納付を引く前です"],
    ["予定に入っていない費用", "月平均"],
  ]);
  expect(csv[8]).toEqual(["広告宣伝費", 32000n]);
  const db = {
    company: { findFirst: () => ({ id: "company" }) },
    cashPlan: { findUnique: () => ({ id: "plan", startedOn: new Date("2027-01-01") }) },
    cashPlanLine: { findMany: () => [] },
    account: { findFirst: () => null },
  };
  expect(await previewCashPlanImport(db as never, csvText(csv))).toMatchObject({
    add: 1,
    total: "-32000",
  });
  expect(
    (await renderPdf(output.pdf!({ company: "架空の会社", periodLabel: "2027/03" }))).length,
  ).toBeGreaterThan(0);
  const plain = {
    ...data,
    hasProspects: false,
    landing: {
      ...landing,
      sales: { ...landing.sales, comparison: null },
      profit: { ...landing.profit, comparison: null },
      cash: { ...landing.cash, comparison: null },
    },
  };
  expect(cashPlanOutput(plain, "profit", false).csv()[2]).toEqual(["項目", "確かな分"]);
  const midYear = {
    ...landing,
    sales: {
      ...landing.sales,
      comparison: { kind: "budget" as const, from: "2027-01", amount: 11_000_000n },
    },
  };
  expect(landingDifference(midYear.sales)).toBe("予算（2027/01 から）との差 +500,000 円");
  expect(
    cashPlanOutput({ ...data, landing: midYear }, "profit", false)
      .csv()
      .flat(),
  ).toContain("予算は 2027/01 からの額に、それより前の月の実績を足した額です");
});
it.each([true, false])(
  "顧客機能が %s のとき予算の確認と保存に同じ選択を渡す",
  async (customers) => {
    mocks.features.mockReturnValue({ customers });
    await previewBudgetAction(3, true);
    await freezeBudgetAction(3, "test", true);
    expect(mocks.preview).toHaveBeenCalledWith({}, 3, { prospects: customers });
    expect(mocks.freeze).toHaveBeenCalledWith({}, 3, "test", {
      actor: "example",
      prospects: customers,
    });
    expect(await freezeBudgetAction(3, "test", "true" as never)).toMatchObject({ ok: false });
    expect(await previewBudgetAction(3, 1 as never)).toMatchObject({ ok: false });
    expect(mocks.freeze).toHaveBeenCalledTimes(1);
    expect(mocks.preview).toHaveBeenCalledTimes(1);
  },
);
it("ホームの表示は資金計画と権限と記帳に従う", async () => {
  const show = async () => {
    const home = await booksHome({
      shell: { today, companyName: null, fiscalYearNo: 3 },
      actions: { items: [] } as never,
      actionMetric: null,
    });
    return renderToStaticMarkup(home);
  };
  expect(await show()).toContain("計算しています");
  mocks.load.mockClear();
  mocks.features.mockReturnValue({ planning: false });
  expect(await show()).not.toContain("今期の見込み");
  mocks.features.mockReturnValue({ planning: true });
  mocks.user.mockReturnValue({ state: "registered", role: "viewer" });
  expect(await show()).not.toContain("今期の見込み");

  mocks.user.mockReturnValue({ state: "registered", role: "owner" });
  mocks.source.mockReturnValue({ ...BOOK, entries: [] });
  expect(await show()).not.toContain("今期の見込み");
  expect(mocks.load).not.toHaveBeenCalled();
});
it("ホームは帳簿を再利用し、集計失敗のときも表示を返す", async () => {
  const show = async () =>
    renderToStaticMarkup(
      await FiscalLandingMetric({ prisma: {} as never, source: BOOK, today, budgeted: true }),
    );
  const html = await show();
  expect(html).toContain("/reports/cashflow?view=plan&amp;mode=profit");
  expect(html.replace(/<[^>]+>/g, "")).toContain("売上 11,500,000 円予算との差 +500,000 円");
  expect(mocks.load).toHaveBeenCalledWith({}, today, BOOK, 12, {
    payrollDetail: false,
    customerDetail: false,
    prospects: false,
  });
  mocks.load.mockResolvedValueOnce({ landing: null });
  expect(await show()).toBe("");
  mocks.load.mockResolvedValueOnce({ landing: { ...landing, state: "starting" } });
  expect(await show()).toContain("帳簿が始まって 1 か月たつと出ます");
  mocks.load.mockImplementationOnce(() => redirect("/setup"));
  await expect(show()).rejects.toThrow("NEXT_REDIRECT");
  mocks.load.mockRejectedValueOnce(new Error("failed"));
  expect(await show()).toContain("集計できませんでした");
  expect(mocks.log).toHaveBeenCalledWith("ERROR", "home.fiscal_landing.failed", expect.any(Object));
});

function mount(element: ReactNode) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  act(() => root.render(<ToastProvider>{element}</ToastProvider>));
  return {
    host,
    close: () => {
      act(() => root.unmount());
      host.remove();
    },
  };
}

it("費用の追加は初期値を入れて開き、保存前に書き込まない", () => {
  const { host, close } = mount(<FiscalLanding {...props} />);
  act(() =>
    host.querySelector<HTMLButtonElement>('[aria-label="広告宣伝費を予定に足す"]')!.click(),
  );
  const form = new FormData(host.querySelector("form")!);
  expect(Object.fromEntries(form)).toMatchObject({
    name: "広告宣伝費",
    kind: "contract",
    amount: "32000",
    startMonth: "2027-01",
    accountId: "ads",
  });
  expect(mocks.save).not.toHaveBeenCalled();
  close();
});

it("予算の商談の選択を変えると確認をやり直す", async () => {
  const { host, close } = mount(<FreezeBudget current={3} years={[3]} customers />);
  act(() => host.querySelector("button")!.click());
  const checkbox = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  expect(checkbox.checked).toBe(false);
  await act(() => {
    host.querySelector<HTMLButtonElement>("dialog button:not([data-dialog-close])")!.click();
    return Promise.resolve();
  });
  expect(host.textContent).toContain("売上高");
  act(() => checkbox.click());
  expect(host.textContent).not.toContain("売上高");
  close();
  expect(
    renderToStaticMarkup(<FreezeBudget current={3} years={[3]} customers={false} />),
  ).not.toContain("商談中の案件も入れる");
});
