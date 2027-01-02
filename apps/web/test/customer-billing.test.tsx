// @vitest-environment jsdom
// Requires features: customers deal-profit invoicing
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type * as DbModule from "@niho-finance/db";
import type { CustomerBillingView } from "@/features/types";
import { BillingHeadline, BillingSection } from "@/app/(app)/sales/customer-billing";
import { BillingControls } from "@/app/customers/profit/billing-controls";
import { openDocument } from "@/app/customers/profit/create-document";
import CustomerPage from "@/app/customers/[id]/page";

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  read: vi.fn(),
  role: "employee",
  invoicing: true,
  enabled: true,
  erased: false,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push }),
  redirect: vi.fn(),
  notFound: vi.fn(),
}));
vi.mock("@/app/customers/actions", () => ({}));
vi.mock("@/app/customers/profit/actions", () => ({}));
vi.mock("@/lib/authz", () => ({
  requirePageRole: vi.fn(),
  selfServiceIdentity: () => ({ id: "u", role: mocks.role, customerAccess: true }),
}));
vi.mock("@/lib/data", () => ({
  db: () => ({
    customer: {
      findFirst: () => (mocks.erased ? { erasedAt: new Date(0), erasedBy: null, deals: [] } : null),
    },
  }),
  loadCompanyFeatures: () => ({
    customers: true,
    dealProfit: mocks.enabled,
    invoicing: mocks.invoicing,
  }),
}));
vi.mock("@/features", async () => ({
  features: [
    {
      ...(await import("@/features/deal-profit")).dealProfit,
      customerBilling: mocks.read,
      billingView: {},
    },
  ],
}));
vi.mock("@niho-finance/db", async (original) => ({
  ...(await original<typeof DbModule>()),
  listCustomerHandlers: () => [],
  listDealStages: () => [],
  listDeletedDeals: () => [],
  getCustomer: () => ({
    id: "c",
    name: "架空の顧客",
    tasks: [],
    deals: [],
  }),
  listCustomerHistory: () => ({ rows: [] }),
}));
const data: CustomerBillingView = {
  customer: { id: "c", name: "架空の顧客", revision: 1 },
  today: "2027-01-02",
  partnerId: "p",
  partners: [{ id: "p", name: "架空の請求先", isActive: true, linkedCustomer: undefined }],
  deals: [],
  recurring: [],
  unbilled: [],
  more: false,
  rows: [],
  remaining: [],
  totals: { unpaid: 0n, overdue: 0n, billed: 0n, paid: 0n, unbilled: null },
};
const row: CustomerBillingView["rows"][number] = {
  type: "invoice",
  id: "a",
  number: "架空の番号",
  title: "制作",
  partnerId: "p",
  partnerName: "架空の請求先",
  issueDate: "2026-12-01",
  dueDate: "2026-12-21",
  paidOn: null,
  status: "sent",
  queue: "overdue",
  total: 1100n,
  balance: 550n,
  unsent: false,
  deals: ["試作"],
  showRecipient: false,
};
const render = (value: CustomerBillingView) =>
  renderToStaticMarkup(
    <>
      <BillingHeadline totals={value.totals} />
      <BillingSection
        Controls={BillingControls}
        data={value}
        selected=""
        PartnerPicker={undefined}
      />
    </>,
  );

it("過去の請求書も顧客に配分した額と宛先を保って開ける", () => {
  const html = render({
    ...data,
    remaining: [{ ...row, id: "older", queue: "paid", showRecipient: true }],
    more: true,
  });
  expect(html).toContain("すべての請求書");
  expect(html).toContain('href="/invoices/older"');
  expect(html).toContain("架空の請求先");
  expect(html).toContain("試作");
});
it("未入金と期日超過を見出しに出し、行から請求書を開く", () => {
  const html = render({
    ...data,
    rows: [row],
    unbilled: [{ id: "d", title: "試作", amount: 2200n, href: "/customers/deals/d" }],
    totals: { ...data.totals, unpaid: 550n, overdue: 550n, billed: 1100n, paid: 550n },
  });
  expect(html).toContain('href="#customer-billing"');
  expect(html).toContain("期日超過 12 日 · 一部入金");
  expect(html).toContain('href="/invoices/a"');
  expect(html).toContain("請求額 1,100 円");
  expect(html).toContain('href="/customers/deals/d"');
  expect(html).toContain("2,200 円");
});
it("入金済みの行には入金日を出し、空なら額を出さない", () => {
  const rows = [1, 2, 3].map((n) => ({
    ...row,
    id: String(n),
    status: "paid" as const,
    queue: "paid" as const,
    balance: 0n,
    paidOn: "2026-12-01" as const,
  }));
  const html = render({
    ...data,
    rows,
    remaining: [{ ...rows[0]!, id: "older" }],
    more: true,
    totals: { ...data.totals, paid: 4400n, billed: 4400n },
  });
  expect(html).not.toContain('href="#customer-billing"');
  expect(html).toContain("入金日 2026/12/01");
  expect(html.match(/href="\/invoices\//gu)).toHaveLength(4);
  expect(html).toContain("すべての請求書");
  expect(render(data)).toContain("請求はありません");
  expect(render(data)).not.toContain("未入金");
});
it("従業員、請求が切、受注・粗利が切では読み取らない", async () => {
  for (const [role, invoicing, enabled] of [
    ["employee", true, true],
    ["accountant", false, true],
    ["accountant", true, false],
  ] as const) {
    Object.assign(mocks, { role, invoicing, enabled });
    const page = await CustomerPage({
      params: Promise.resolve({ id: "c" }),
      searchParams: Promise.resolve({}),
    });
    expect(page.props).toMatchObject({ billing: null });
  }
  Object.assign(mocks, { role: "accountant", invoicing: true, enabled: true, erased: true });
  await CustomerPage({
    params: Promise.resolve({ id: "c" }),
    searchParams: Promise.resolve({}),
  });
  expect(mocks.read).not.toHaveBeenCalled();
});
it("請求先が決まっていれば案件なしで入力へ進む。案件を選ぶ場合は案件を引き継ぐ", () => {
  const push = vi.fn();
  for (const type of ["quote", "recurring"] as const)
    openDocument({ push }, type, { dealId: "a", customerId: "c" });
  expect(push.mock.calls).toEqual([
    ["/invoices/new?type=quote&deal=a"],
    ["/invoices/recurring/new?deal=a"],
  ]);
  const div = document.createElement("div");
  document.body.appendChild(div);
  const root = createRoot(div);
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  act(() =>
    root.render(
      <BillingSection
        Controls={BillingControls}
        data={data}
        selected=""
        PartnerPicker={undefined}
      />,
    ),
  );
  const click = (label: string) =>
    act(() => [...div.querySelectorAll("button")].find((b) => b.textContent === label)!.click());
  click("書類を作る");
  click("請求書を作る");
  expect(mocks.push).toHaveBeenCalledWith("/invoices/new?type=invoice&customer=c");
  act(() => root.unmount());
  div.remove();
});
