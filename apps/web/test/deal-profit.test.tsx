// @vitest-environment jsdom
// Requires features: customers deal-profit
import DealsPage from "@/app/customers/deals/page";
import ProfitPage from "@/app/customers/profit/page";
import { GET as profitExport } from "@/app/customers/profit/export/route";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type * as DbModule from "@niho-finance/db";
import type { DealProfitDetail, DealProfitList } from "@niho-finance/db";
import { ProfitList } from "@/app/customers/profit/list";
import type { Fee } from "@/app/customers/profit/fee";
import { ProfitDetail } from "@/app/customers/profit/detail";
import { recordSections } from "@/app/customers/profit/record";
import { rate } from "@/app/customers/profit/numbers";
import type { Context } from "@/app/customers/data";
import { dealProfit } from "@/features/deal-profit";

const mocks = vi.hoisted(() => ({
  enabled: true,
  role: "owner",
  view: "",
  redirect: vi.fn(),
  list: vi.fn(),
  push: vi.fn(),
  feeInvoice: vi.fn(),
  fee: vi.fn(),
}));
vi.mock("@/features", async () => ({
  features: [(await import("@/features/deal-profit")).dealProfit],
}));
vi.mock("next/headers", () => ({ cookies: () => ({ get: () => ({ value: mocks.view }) }) }));
vi.mock("next/navigation", () => ({
  redirect: mocks.redirect,
  useRouter: () => ({ push: mocks.push }),
}));
vi.mock("@/lib/authz", () => ({
  requirePageRole: vi.fn(),
  authorizeRoute: () => null,
  selfServiceIdentity: () => ({ role: mocks.role, id: "a", customerAccess: true }),
}));
vi.mock("@/lib/pdf/download", () => ({ textResponse: (csv: string) => new Response(csv) }));
vi.mock("@/lib/data", () => ({
  db: () => ({}),
  loadCompanyFeatures: () => ({ customers: true, dealProfit: mocks.enabled }),
}));
vi.mock("@niho-finance/db", async (importOriginal) => ({
  ...(await importOriginal<typeof DbModule>()),
  getPrismaClient: () => ({}),
  getCompanyFeatures: () => ({ dealProfit: true }),
  recordExport: vi.fn(),
  listCustomerHandlers: () => [],
  listDealStages: () => [],
  listDealCustomers: () => ({ rows: [], more: false }),
  listDealProfit: mocks.list,
  listDeals: () => [
    {
      stage: { id: "s", name: "進行中" },
      count: 1,
      totalAmount: 100n,
      unknownCount: 0,
      deals: [
        {
          id: "a",
          customerId: "c",
          title: "試作",
          customer: { name: "架空商事" },
          amount: 100n,
          nextTask: { dueOn: new Date("2027-01-01"), content: "連絡" },
        },
      ],
    },
  ],
}));
vi.mock("@/app/customers/actions", () => ({}));
vi.mock("@/app/customers/profit/actions", () => ({
  editAction: vi.fn(),
  feeInvoiceAction: mocks.feeInvoice,
  feeAction: mocks.fee,
  feeResultAction: vi.fn(),
}));
const today = "2027-01-02";
const context: Context = {
  tabs: [],
  profit: { prefix: "/customers/deals/" },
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
  customer: { id: "c", name: "架空商事", erased: false },
  stage: "受注",
  stageId: "stage",
  stageKind: "won",
  revision: 1,
  amount: null,
  expectedOn: null,
  memo: null,
  breakdown: { sales: 60n, outstanding: 40n, expenses: 110n, labour: 0n },
  budget: { sales: null, expenses: null, labour: null, cost: null, gross: null },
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
  netOutstanding: 40n,
  actualExpenses: 80n,
  purchase: 30n,
  forecastSales: 100n,
  forecastCost: 110n,
  forecast: -10n,
};
const result: DealProfitList = {
  deals: [deal],
  counts: { active: 1, before: 0, completed: 0, mine: 0, all: 1 },
  exempt: false,
  inclusive: true,
  rows: [],

  quotes: [],
};
const filter = { show: "active", q: "", from: "", to: "", assigneeId: "" };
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
  expect(render("2027-01")).not.toContain("粗利（見込み）");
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
  const sections = recordSections([
    row,
    { ...row, id: "both", mixed: true },
    { ...row, id: "sale", purchase: false },
    { ...row, id: "recurring", kind: "recurring", label: "定期請求" },
    ...["見積書", "請求書", "納品書", "発注書"].map((label) => ({
      ...row,
      id: label,
      kind: "invoice" as const,
      label,
    })),
  ]);
  expect(
    Object.fromEntries(Object.entries(sections).map(([key, rows]) => [key, rows.map((r) => r.id)])),
  ).toEqual({
    見積書: ["見積書"],
    納品書: ["納品書"],
    発注: ["発注書"],
    売上: ["both", "sale", "recurring", "請求書"],
    "仕入・経費": ["x", "both"],
  });
  const detail: DealProfitDetail = {
    ...result,
    nextTask: null,
    others: [],
    partnerId: null,
    labourMonths: [],
    deal: { ...deal, order: null, outstanding: null },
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
  const html = renderToStaticMarkup(
    <ProfitDetail context={context} stages={[]} result={detail} today={today} />,
  );
  for (const word of [
    "受注を追加",
    "完了にする",
    "受注額を入力してください",
    "下書き",
    "金額が変わりました。分け直してください",
    "付けた取引が取り消されました",
    "代わりの取引を付ける",
    "登録済みから選ぶ",
    "予算を決める",
  ])
    expect(html).toContain(word);
  expect(html).not.toContain("人件費");
  expect(html).not.toContain("発注書を作る");
  expect(html).not.toContain("見積書を作る");
  expect(html).not.toContain("請求書を作る");
  expect(html).not.toContain('id="発注"');
  expect(html).not.toContain('id="見積書"');
  expect(html).toContain('id="予定"');
  expect(html).toContain('id="原価"');
  expect(html).toContain('role="tablist"');
  expect(html).toContain("<table");
  expect(html).toContain('role="img"');
  expect(html).toContain("赤字見込み");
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
      context={context}
      stages={[]}
      result={{
        ...result,
        deal: pending,
        rows: [],
        nextTask: null,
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
  expect(detail).toContain("受注がありません");
  expect(detail).not.toContain("受注額を入力してください");
});

it("自分の担当では担当欄を隠し、他の条件を引き継ぐ", () => {
  const html = renderToStaticMarkup(
    <ProfitList
      result={result}
      context={context}
      filter={{ ...filter, show: "mine", q: "試作", from: "2027-01" }}
    />,
  );
  expect(html).not.toContain('name="assigneeId"');
  expect(html).toContain("show=before&amp;q=" + encodeURIComponent("試作") + "&amp;from=2027-01");
  expect(html).toContain("show=mine");
  expect(html).not.toContain("粗利（見込み）");
});

it("受注・粗利が切か従業員なら一覧指定でも従来の画面を使う", async () => {
  for (const [enabled, role] of [
    [false, "owner"],
    [true, "employee"],
    [true, "owner"],
  ] as const) {
    mocks.enabled = enabled;
    mocks.role = role;
    mocks.view = "stage";
    const html = renderToStaticMarkup(
      await DealsPage({
        searchParams: Promise.resolve({ view: role === "owner" && enabled ? "stage" : "list" }),
      }),
    );
    expect(html).toContain("状況");
    expect(html).toContain(
      enabled && role === "owner" ? "/customers/deals/a" : "/customers/c?deal=a",
    );
    expect(html.includes("フェーズ別")).toBe(enabled && role === "owner");
    expect(html).not.toContain("収支");
    expect(mocks.list).not.toHaveBeenCalled();
  }
});
it("旧URLは表示と絞り込みを引き継ぐ", async () => {
  await ProfitPage({
    searchParams: Promise.resolve({
      status: "open",
      q: "試作",
      from: "2027-01",
      to: "2027-02",
      assigneeId: "a",
      page: "2",
    }),
  });
  expect(mocks.redirect).toHaveBeenCalledWith(
    "/customers/deals?view=list&show=active&assigneeId=a&q=" +
      encodeURIComponent("試作") +
      "&from=2027-01&to=2027-02&page=2",
  );
});

it("表示の指定を優先し、指定が無ければ端末の表示に戻る", async () => {
  mocks.enabled = true;
  mocks.role = "owner";
  mocks.view = "stage";
  mocks.list.mockReturnValue(result);
  const page = async (view?: string) => {
    const element = await DealsPage({ searchParams: Promise.resolve(view ? { view } : {}) });
    return renderToStaticMarkup(
      element.type === dealProfit.dealProfit!.DealList
        ? await dealProfit.dealProfit!.DealList({ query: {} })
        : element,
    );
  };
  expect(await page()).toContain("状況");
  expect(await page("list")).toContain("粗利（実績）");
  mocks.view = "";
  expect(await page()).toContain("粗利（実績）");
});

it("登録から直接入力を開き、見込みと実績をキーボードで切り替える", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const detail: DealProfitDetail = {
    ...result,
    deal,
    rows: [],
    orders: [],
    items: [],
    nextTask: null,
    plan: null,
    partnerId: null,
    others: [],
    labourMonths: [],
  };
  const click = (label: string) =>
    act(() => [...host.querySelectorAll("button")].find((b) => b.textContent === label)!.click());
  try {
    act(() =>
      root.render(
        <ProfitDetail
          context={context}
          stages={[]}
          today={today}
          result={detail}
          documents={{ invoicing: true, payables: true, partners: [], partnerId: null }}
        />,
      ),
    );
    const tab = host.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')!;
    expect(tab.textContent).toBe("見込み");
    act(() => {
      tab.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    expect(host.querySelector("table")!.textContent).toContain("実績");
    expect(host.querySelector("svg")!.getAttribute("aria-label")).toContain("実績");
    click("登録");
    click("見積書を作る");
    expect(host.querySelector("dialog[open]")?.textContent).toContain("宛先");
    expect(host.querySelector("select#documentType")).toBeNull();
    act(() => {
      host.querySelector("dialog[open]")!.dispatchEvent(new Event("cancel", { bubbles: true }));
    });
    click("予算を決める");
    const form = new FormData(host.querySelector("dialog[open] form")!);
    expect(form.get("dealRevision")).toBe("1");
    expect(form.get("expectedRevision")).toBe("0");
    expect(form.has("plannedCost")).toBe(true);
    expect(form.has("stageId")).toBe(false);
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("一覧の書き出しリンクで画面と同じ条件・案件をCSVに出す", async () => {
  mocks.enabled = true;
  mocks.role = "owner";
  const query = { show: "mine", assigneeId: "他の担当", q: "架空", from: "2027-01", to: "2027-02" };
  const selected = [deal, { ...deal, id: "b", title: "架空の設計" }];
  mocks.list.mockClear();
  mocks.list.mockReturnValue({ ...result, deals: selected });
  const html = renderToStaticMarkup(await dealProfit.dealProfit!.DealList({ query }));
  const host = document.createElement("div");
  host.innerHTML = html;
  const href = host.querySelector('a[href^="/customers/profit/export"]')!.getAttribute("href")!;
  const csv = await (await profitExport(new Request("https://example.com" + href))).text();
  const names = csv
    .trim()
    .split("\r\n")
    .slice(1)
    .map((row) => row.split(",")[1]);
  expect(names).toEqual(selected.map((row) => row.title));
  expect(mocks.list.mock.calls[0]![1]).toEqual({ ...query, assigneeId: "", userId: "a" });
  expect(mocks.list.mock.calls[1]![1]).toEqual(mocks.list.mock.calls[0]![1]);
  expect([...host.querySelectorAll('[role="row"] a')].map((a) => a.getAttribute("href"))).toEqual(
    selected.map((row) => "/customers/deals/" + row.id),
  );
});

it("成果報酬は受注の後に出し、未請求の件数と請求機能で操作を切り替える", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const date = new Date(today);
  const receivedAt = new Date("2027-01-01T18:10:00Z");
  const common = {
    dealId: deal.id,
    createdAt: date,
    createdById: null,
    deletedAt: null,
    deletedById: null,
    revision: 1,
  };
  const row = {
    ...common,
    id: "r",
    externalId: null,
    label: "購入",
    occurredOn: date,
    baseAmount: 1560000n,
    cancelledAt: null,
    draftedAt: null,
    invoiceId: null,
    invoice: null,
    billedAmount: null,
    billedRateBp: null,
    state: "unbilled",
    appliedRateBp: 300,
    amount: 46800n,
    reviewReason: null,
  };
  const fee: Fee = {
    setting: {
      ...common,
      rateBp: 300,
      itemName: "成果報酬",
      baseName: "手数料",
      startOn: date,
      endOn: null,
      receivedAt,
    },
    receivedAt,
    total: 93600n,
    unbilledCount: 2,
    unbilledTotal: 93600n,
    partnerId: null,
    invoiceDisabledReason: null,
    results: [
      row,
      { ...row, id: "s", externalId: "external-secret" },
      {
        ...row,
        id: "t",
        state: "cancelled",
        cancelledAt: date,
        amount: 0n,
        billedAmount: 46800n,
        invoiceId: "draft",
        invoice: { id: "draft", number: "下書き", status: "draft" },
        reviewReason: "成果が取り消されました",
      },
    ],
  };
  const detail: DealProfitDetail = {
    ...result,
    deal,
    rows: [],
    orders: [],
    items: [],
    nextTask: null,
    plan: null,
    partnerId: null,
    others: [],
    labourMonths: [],
  };
  const render = (value: Fee | null, invoicing = true, partnerId: string | null = null) =>
    act(() =>
      root.render(
        <ProfitDetail
          context={context}
          stages={[]}
          today={today}
          result={detail}
          fee={value}
          documents={{
            invoicing,
            payables: false,
            partnerId,
            partners: [{ id: "p", name: deal.customer.name, isActive: true }],
          }}
        />,
      ),
    );
  const click = (label: string, area: Element = host) =>
    act(() => [...area.querySelectorAll("button")].find((b) => b.textContent === label)!.click());
  const dialog = () => host.querySelector("dialog[open]")!;
  const close = () =>
    act(() => {
      dialog().dispatchEvent(new Event("cancel", { bubbles: true }));
    });
  const interact = async (action: () => void) => {
    await act(async () => {
      action();
      await Promise.resolve();
    });
  };
  const submit = () => interact(() => dialog().querySelector("form")!.requestSubmit());
  try {
    render(null);
    expect(host.querySelector("#成果報酬")).toBeNull();
    click("登録");
    click("成果報酬の料率を決める");
    const form = new FormData(dialog().querySelector("form")!);
    expect(form.get("itemName")).toBe("成果報酬");
    expect(form.get("startOn")).toBe(today);
    dialog().querySelector<HTMLInputElement>("#rate")!.value = "0";
    dialog().querySelector<HTMLInputElement>("#baseName")!.value = "手数料";
    mocks.fee.mockResolvedValue({
      ok: false,
      error: "料率を確認",
      fieldErrors: { rate: "料率を確認" },
    });
    await submit();
    expect(dialog().querySelector("#rate-error")?.textContent).toBe("料率を確認");
    close();

    render(fee, false);
    const section = host.querySelector("#成果報酬")!;
    expect(section.previousElementSibling?.id).toBe("受注");
    expect(section.textContent).toContain("3%・手数料・2027年1月2日から");
    expect(section.textContent).toContain("最後の連携 1月2日 3:10");
    expect(section.textContent).not.toContain("請求書を作る");
    expect(section.textContent).not.toContain("external-secret");
    render(fee);
    const rows = section.querySelectorAll('[role="row"]');
    expect(rows[1]!.textContent).not.toContain("変更");
    expect(rows[2]!.querySelector("a")?.getAttribute("href")).toBe("/invoices/draft");
    expect(rows[2]!.textContent).toContain("取消");
    expect(rows[2]!.querySelector(".num")?.textContent).toBe("");
    click("確認済みにする", rows[2]);
    expect(dialog().textContent).toContain("請求したときの額 46,800 円");
    expect(dialog().textContent).toContain("今の額 0 円");
    close();
    click("変更", rows[2]);
    expect(dialog().querySelector("#baseAmount, #occurredOn")).toBeNull();
    expect(dialog().querySelector("#label")).toBeTruthy();
    close();

    mocks.feeInvoice.mockResolvedValue({ ok: true, data: "new" });
    click("請求書を作る（2件 93,600円）", section);
    expect(dialog().textContent).toContain("宛先");
    await submit();
    const sent = mocks.feeInvoice.mock.calls.at(-1)![0] as FormData;
    expect(sent.get("partnerId")).toBe("p");
    expect(sent.get("resultId")).toBe("all");
    expect(mocks.push).toHaveBeenCalledWith("/invoices/new/edit");
    render(fee, true, "p");
    await interact(() => rows[0]!.querySelector<HTMLButtonElement>("button")!.click());
    const single = mocks.feeInvoice.mock.calls.at(-1)![0] as FormData;
    expect(single.get("resultId")).toBe("r");
    render({ ...fee, results: [row], unbilledCount: 1, unbilledTotal: row.amount });
    expect(section.textContent).toContain("請求書を作る（1件 46,800円）");
    expect(section.querySelector('[role="row"]')?.textContent).not.toContain("請求書を作る");
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
