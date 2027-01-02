// Requires features: customers deal-profit
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { DealProfitDetail, DealProfitList } from "@niho-finance/db";
import { ProfitList } from "@/app/customers/profit/list";
import { ProfitDetail } from "@/app/customers/profit/detail";
import { rate } from "@/app/customers/profit/numbers";
import type { Context } from "@/app/customers/data";
import { dealProfit } from "@/features/deal-profit";

vi.mock("@/app/customers/actions", () => ({}));
vi.mock("@/app/customers/profit/actions", () => ({}));
const today = "2027-01-02";
const context: Context = {
  tabs: [{ key: "profit", label: "粗利", href: "/customers/profit" }],
  profit: { tab: "/customers/profit", prefix: "/customers/deals/" },
  today,
  userId: "a",
  handlers: [],
  owner: true,
  kinds: { company: "会社", person: "個人" },
  records: { phone: "電話", message: "メール", visit: "訪問", meeting: "面談", memo: "メモ" },
  reasons: {
    price: "価格",
    competitor: "競合",
    timing: "時期",
    unreachable: "連絡",
    other: "その他",
  },
  states: { open: "進行中", won: "受注", lost: "失注", hold: "保留" },
};
const deal: DealProfitDetail["deal"] = {
  id: "a",
  title: "架空の制作",
  customer: { id: "c", name: "架空商事" },
  stage: "受注",
  assigneeId: null,
  assignee: "—",
  ordered: true,
  completed: false,
  due: "2027-01-01",
  completedOn: null,
  plannedCost: null,
  planRevision: 0,
  closedOn: null,
  order: 100n,
  sales: 60n,
  cost: 80n,
  gross: -20n,
  outstanding: 40n,
  purchase: 30n,
  forecastSales: 100n,
  forecastCost: 110n,
  forecast: -10n,
};
const result: DealProfitList = {
  deals: [deal],
  exempt: false,
  inclusive: true,
  rows: [],

  quotes: [],
};
const filter = { status: "open", q: "", from: "", to: "", assigneeId: "" };
it("粗利の入口は機能と役割の両方を確認する", () => {
  const { visible } = dealProfit.dealProfit!;
  expect(visible(false, { role: "owner" })).toBe(false);
  expect(visible(true, { role: "owner" })).toBe(true);
  expect(visible(true, { role: "accountant", customerAccess: true })).toBe(true);
  expect(visible(true, { role: "employee", customerAccess: true })).toBe(false);
  expect(visible(true, { role: "accountant", customerAccess: false })).toBe(false);
});
it("一覧は合計と警告を出し、期間を選ぶと受注残と見込みを隠す", () => {
  const render = (from: string) =>
    renderToStaticMarkup(
      <ProfitList result={result} context={context} filter={{ ...filter, from }} />,
    );
  const html = render("");
  expect(html).toContain("合計");
  expect(html).toContain("納期超過");
  expect(html).toContain("赤字見込み");
  expect(html).toContain("text-danger");
  expect(html).toContain("/customers/deals/a");
  expect(render("2027-01")).not.toContain("見込みの粗利");
  expect(rate(-20n, 60n)).toBe("−33.3%");
  expect(rate(0n, 0n)).toBe("—");
});
it("収支に未定の案内・下書き・取消と分け直しを表示する", () => {
  const row = {
    id: "x",
    title: "架空の取引",
    kind: "journal" as const,
    party: null,
    label: "取引",
    status: "取消済み",
    date: today,
    number: "",
    purchase: true,
    mixed: false,
    basis: 0n,
    tax: 0n,
    needsReview: true,
    exempt: false,
    linkId: "link",
    amount: null,
    allocated: 0n,
    inheritedFrom: [],
    purchaseOrderId: null,
    sales: 0n,
    cost: 0n,
    remaining: 0n,
  };
  const detail: DealProfitDetail = {
    ...result,
    others: [],
    partnerId: null,
    labourMonths: [],
    deal: { ...deal, order: null, outstanding: null, forecast: null },
    orders: [],
    items: [],
    plan: null,
    rows: [
      row,
      {
        ...row,
        id: "y",
        kind: "invoice",
        purchase: false,
        label: "請求書",
        status: "下書き",
        needsReview: false,
      },
    ],
  };
  const html = renderToStaticMarkup(<ProfitDetail result={detail} today={today} />);
  for (const word of [
    "受注を追加",
    "完了にする",
    "受注額を入力してください",
    "下書き",
    "金額が変わりました。分け直してください",
    "付けた取引が取り消されました",
    "代わりの取引を付ける",
    "原価を付ける",
    "請求書を付ける",
  ])
    expect(html).toContain(word);
  expect(html).not.toContain("人件費");
});

it("一覧は、時間単価の無い案件を行と合計で知らせる", () => {
  const labour = {
    minutes: 90,
    cost: 0n,
    missing: true,
    plannedMinutes: null,
    revision: 0,
    isOpen: null,
  };
  const render = (deals: DealProfitList["deals"]) =>
    renderToStaticMarkup(
      <ProfitList result={{ ...result, deals }} context={context} filter={filter} />,
    );
  const html = render([deal, { ...deal, id: "b", labour }]);
  expect(html).toContain("時間単価がありません");
  expect(html).toContain("時間単価なし 1 件");
  expect(render([deal, { ...deal, id: "b", labour: { ...labour, missing: false } }])).not.toContain(
    "時間単価",
  );
});

it("未受注と金額未定を区別し、分かる金額を合計する", () => {
  const pending = {
    ...deal,
    id: "b",
    ordered: false,
    order: null,
    outstanding: null,
    forecast: null,
  };
  const unknown = { ...pending, id: "c", ordered: true };
  const html = renderToStaticMarkup(
    <ProfitList
      result={{ ...result, deals: [deal, pending, unknown] }}
      context={context}
      filter={filter}
    />,
  );
  expect(html).toContain("未受注");
  expect(html).toContain("金額未定");
  expect(html).toContain("未定 1 件");
  expect(html).toContain("min-[1280px]:block");
  expect(html).toContain("md:grid-cols-2");
  const detail = renderToStaticMarkup(
    <ProfitDetail
      result={{
        ...result,
        deal: pending,
        rows: [],
        others: [],
        partnerId: null,
        labourMonths: [],
        orders: [],
        items: [],
        plan: null,
      }}
      today={today}
    />,
  );
  expect(detail).toContain("受注はまだありません");
  expect(detail).not.toContain("受注額を入力してください");
});
