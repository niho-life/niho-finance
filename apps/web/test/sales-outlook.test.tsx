// @vitest-environment jsdom
// Requires features: books
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { buildCashPlan, type CashPlanMovement } from "@niho-finance/reports";
import { BOOK, FY1_YEAR } from "../../../packages/reports/test/fixtures/book";
import { SalesOutlookChart } from "@/app/(app)/reports/_components/sales-outlook-chart";
import { CashPlanEdit, OutlookBreakdown } from "@/app/(app)/reports/_components/cash-plan-controls";
import {
  cashPlanViewRows,
  outlookNotices,
  outlookParams,
  lineStatus,
  type Plan,
} from "@/app/(app)/reports/_lib/cash-plan-view";
import { parseReportParams, reportHref, exportHref } from "@/app/(app)/reports/_lib/query";
import { cashPlanOutput } from "@/app/(app)/reports/_lib/export";
import { renderPdf } from "@/lib/pdf/render";
import { ToastProvider } from "@/components/ui/toast";

const settle = vi.hoisted(() => vi.fn());
vi.mock("@/app/(app)/reports/cashflow/plan-actions", () => ({ settleCashPlanLineAction: settle }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const item = {
  id: "a",
  label: "架空の案件名",
  counterparty: "架空の顧客名",
  date: "2027-05-01" as const,
  href: "/customers/deals/a",
};
const order: CashPlanMovement = {
  layer: "order",
  key: "outlook:order",
  name: "受注済みの案件",
  item,
  amount: 110n,
  profit: 100n,
  cashMonth: "2027-06",
  profitMonth: "2027-05",
  accountId: "sales",
  segmentId: null,
  assumptionId: null,
};
const prospect: CashPlanMovement = {
  ...order,
  layer: "prospect",
  key: "outlook:prospect",
  name: "商談中の案件",
  amount: 220n,
  profit: 200n,
};
const view = (moves: CashPlanMovement[]) =>
  buildCashPlan("2027-05-01", "2027-05-01", 0n, moves, new Map());
const notices = {
  undated: { count: 3, amount: 1_200_000n, cost: 300_000n },
  prospectsWithoutDate: { count: 4, amount: 0n },
  excludedReceipts: { count: 2, amount: 330_000n },
  recurringInvoiceOverlap: ["架空の定期取引"],
};
const plan = (prospects: boolean): Plan => ({
  landing: null,
  view: view(prospects ? [order, prospect] : [order]),
  certainView: view([order]),
  prospectView: view([order, prospect]),
  opening: 0n,
  hasProspects: true,
  suppressed: [],
  contractOverlap: [],
  planId: null,
  revision: 0,
  ...notices,
  source: BOOK,
  lines: [],
  overlaps: {},
  insuranceSettingsMissing: false,
  start: "2027-05-01",
  end: "2028-04-30",
  today: "2027-05-01",
});

it("資金と損益で内訳と商談の行を切り替える", () => {
  for (const mode of ["cash", "profit"] as const) {
    const rows = cashPlanViewRows(plan(true).view, mode);
    expect(rows.find((row) => row.layer === "order")?.items).toMatchObject([
      {
        ...item,
        month: mode === "cash" ? "2027-06" : "2027-05",
        amount: mode === "cash" ? 110n : 100n,
      },
    ]);
    expect(rows.some((row) => row.layer === "prospect")).toBe(true);
    expect(cashPlanViewRows(plan(false).view, mode).some((row) => row.layer === "prospect")).toBe(
      false,
    );
  }
  const hidden = cashPlanViewRows(view([{ ...order, item: undefined }]), "profit").find(
    (row) => row.layer,
  )!;
  const html = renderToStaticMarkup(
    <OutlookBreakdown label={hidden.label} items={hidden.items!} />,
  );
  expect(html).toContain("顧客を扱う人が内訳を見られます");
  expect(html).not.toMatch(/button|架空の顧客名|架空の案件名/);
});

it("取り消した売上は売上から差し引き、費用に出さない", () => {
  const posted = (profit: bigint): CashPlanMovement => ({
    key: "profit:sales",
    name: "架空の売上の科目",
    cashMonth: null,
    profitMonth: "2027-05",
    amount: 0n,
    profit,
    accountId: "sales",
    segmentId: null,
    assumptionId: null,
    side: "income",
  });
  const rows = cashPlanViewRows(view([posted(1_000n), posted(-400n)]), "profit");
  const first = (key: string) => rows.find((row) => row.key === key)?.values[0];
  expect([first("in:profit:sales"), first("in"), first("out"), first("profit")]).toEqual([
    600n,
    600n,
    0n,
    600n,
  ]);
  expect(first("out:profit:sales")).toBeUndefined();
});

it("知らせの件数と権限に応じてリンクを出す", () => {
  const visible = outlookNotices(notices, true);
  expect(visible.map((n) => n.link?.label)).toEqual([
    "案件を見る",
    "案件を見る",
    "売掛を見る",
    "定期取引の設定を開く",
  ]);
  expect(visible[0]?.text).toContain("原価 300,000 円");
  expect(outlookNotices(notices, false)[0]?.link).toBeUndefined();
  const costOnly = { ...notices, undated: { count: 0, amount: 0n, cost: 300_000n } };
  expect(outlookNotices(costOnly, true)[0]?.text).toBe(
    "時期が未定の案件の原価 300,000 円は入っていません",
  );
  expect(
    outlookNotices(
      {
        undated: { count: 0, amount: 0n, cost: 0n },
        prospectsWithoutDate: { count: 0, amount: 0n },
        excludedReceipts: { count: 0, amount: 0n },
        recurringInvoiceOverlap: [],
      },
      true,
    ),
  ).toEqual([]);
});

it("切替も書き出しも期と商談中の条件を保つ", () => {
  for (const mode of ["cash", "profit"] as const) {
    const params = outlookParams(mode, true);
    for (const href of [
      reportHref("cashflow", FY1_YEAR, params),
      exportHref("cashflow", "csv", FY1_YEAR, params),
      exportHref("cashflow", "pdf", FY1_YEAR, params),
    ]) {
      const url = new URL(href, "https://example.invalid");
      expect(url.searchParams.get("fy")).toBe(String(FY1_YEAR.fiscalYear.no));
      expect(parseReportParams(Object.fromEntries(url.searchParams), BOOK)).toMatchObject({
        cashPlan: true,
        prospects: true,
        cashPlanMode: mode,
      });
    }
  }
  expect(parseReportParams({ view: "plan" }, BOOK).prospects).toBe(false);
});

it("図は売上を順に積み、取消を下に描き、予算を重ねる", () => {
  const actual = { ...order, layer: undefined, key: "profit:sales" };
  const chart = (moves: CashPlanMovement[], prospects = true) =>
    renderToStaticMarkup(
      <SalesOutlookChart
        view={view(moves)}
        salesAccounts={new Set(["sales"])}
        prospects={prospects}
        budget={[{ month: "2027-05", accountId: "sales", amount: 400n, segmentId: null }]}
      />,
    );
  expect(chart([{ ...actual, profit: 0n }])).toBe("");
  const host = document.createElement("div");
  const moves = [
    prospect,
    { ...actual, assumptionId: "manual" },
    { ...order, layer: "recurring" as const },
    order,
    actual,
    { ...actual, profitMonth: "2027-06", profit: -90n },
    { ...actual, accountId: "other", profit: 1000n },
  ];
  host.innerHTML = chart(moves);
  const bars = [...host.querySelectorAll("rect")];
  expect(bars.map((bar) => bar.textContent?.split(" ")[1])).toEqual([
    "実績",
    "受注済みの案件",
    "定期請求",
    "手で足した行",
    "商談中の案件",
    "実績",
  ]);
  expect(bars[5]?.getAttribute("y")).toBe(host.querySelector("line")?.getAttribute("y1"));
  expect(host.querySelector("path title")?.textContent).toContain("予算");
  expect(chart(moves, false)).not.toContain("商談中の案件");
});

it.each([false, true])("CSV・PDFの合計と知らせが画面に一致する（商談中 %s）", async (prospects) => {
  const data = plan(prospects);
  const output = cashPlanOutput(data, "profit", prospects);
  const csv = output.csv();
  expect(csv[0]?.[0]).toBe("収支の見込み");
  expect(csv[1]?.[0] === "商談中の案件を含む").toBe(prospects);
  const rows = cashPlanViewRows(data.view, "profit");
  const total = rows.find((row) => row.key === "in")!;
  expect(csv.find((row) => row[0] === total.label)).toEqual([total.label, ...total.values]);
  // The notices come before the paste table: a row after it would fail when it is pasted back.
  const notices = outlookNotices(data, false);
  const table = csv.findIndex((row) => row[0] === "種類");
  expect(csv[table - 1]).toEqual([]);
  expect(csv[table - 2]?.[0]).toBe(notices.at(-1)?.text);
  expect(csv.slice(table + 1)).toHaveLength(data.lines.length);
  const document = output.pdf!({ company: "架空の会社", periodLabel: "2027/05" });
  expect(document.props).toMatchObject({
    rows,
    prospects,
    notices: outlookNotices(data, false).map((n) => n.text),
  });
  expect((await renderPdf(document)).length).toBeGreaterThan(0);
});

it("済みの操作は行の更新日時を送り、競合を表示する", async () => {
  const line: Plan["lines"][number] = {
    id: "a",
    name: "架空の予定",
    direction: "in",
    kind: "sale",
    amount: 100n,
    startMonth: "2027-05",
    endMonth: null,
    growthYen: 0n,
    growthBps: 0,
    timing: 0,
    accountId: "sales",
    partnerId: null,
    segmentId: null,
    counterparty: null,
    insured: false,
    updatedAt: new Date("2027-05-01"),
  };
  const data = plan(false);
  const status = lineStatus(data, line)!;
  expect(lineStatus(data, { ...line, partnerId: "partner" })).toBeUndefined();
  expect(lineStatus(data, { ...line, settledThrough: "2027-05" })?.settled).toBe(true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  settle.mockResolvedValue({ ok: false, error: "行が更新されました" });
  act(() =>
    root.render(
      <ToastProvider>
        <CashPlanEdit
          line={line}
          status={status}
          choices={{ accounts: [], partners: [], segments: [], showSegments: false }}
        />
      </ToastProvider>,
    ),
  );
  act(() => host.querySelector("button")!.click());
  expect(host.textContent).toContain("この科目の今月の実績");
  await act(async () => {
    [...host.querySelectorAll("button")]
      .find((b) => b.textContent === "今月分は済みにする")!
      .click();
    await Promise.resolve();
  });
  expect(settle).toHaveBeenCalledWith(line.id, status.updatedAt, true);
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("更新されました");
  act(() => root.unmount());
  host.remove();
});
