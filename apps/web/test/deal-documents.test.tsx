// Requires features: customers deal-profit invoicing
import type { ComponentProps, ReactElement } from "react";
import { renderToStaticMarkup as render } from "react-dom/server";
import { it, expect, vi, beforeEach } from "vitest";
import type * as DbModule from "@niho-finance/db";
import type { DocumentDeal, DealProfitDetail } from "@niho-finance/db";
import { DealField } from "@/components/entry-deal";
import { DocumentSheet } from "@/app/customers/profit/create-document";

import { documentDeal, DocumentDealPanel } from "@/lib/document-deals";
import { createInvoiceDraftAction } from "@/app/(app)/invoices/actions";
import NewInvoicePage from "@/app/(app)/invoices/new/page";
import DealProfitPage from "@/app/customers/deals/[id]/page";

const mocks = vi.hoisted(() => ({
  enabled: true,
  role: "owner",
  access: true,
  read: vi.fn(),
  order: vi.fn(),
  panel: vi.fn(),
  save: vi.fn(),
  create: vi.fn(),
  detail: vi.fn(),
  prisma: { partner: { findMany: vi.fn(() => []) } },
}));
vi.mock("@/features", async () => {
  const { dealProfit } = await import("@/features/deal-profit");
  return {
    features: [
      {
        ...dealProfit,
        dealProfit: {
          ...dealProfit.dealProfit,
          loadDocumentDeal: mocks.read,
          orderInput: mocks.order,
          DealPanel: mocks.panel,
          saveWithDeal: mocks.save,
        },
      },
    ],
  };
});
vi.mock("@/lib/authz", () => ({
  authorizeAction: () => null,
  requirePageRole: vi.fn(),
  currentUser: () => ({ state: "registered", role: mocks.role, customerAccess: mocks.access }),
}));
vi.mock("@/lib/data", () => ({
  db: () => mocks.prisma,
  loadCompanyFeatures: () => ({ dealProfit: mocks.enabled, invoicing: true, payables: true }),
}));
vi.mock("@/lib/actor", () => ({
  actor: () => "owner@example.com",
  ActorError: class extends Error {},
}));
vi.mock("@/app/customers/data", () => ({
  customerData: () => ({
    prisma: mocks.prisma,
    context: { profit: true, tabs: [], handlers: [], today: "2027-01-02" },
  }),
}));
vi.mock("@/app/customers/profit/actions", () => ({ orderAction: vi.fn() }));
vi.mock("@/app/customers/actions", () => ({}));
vi.mock("@/components/partners/actions", () => ({}));
vi.mock("@/components/ui/toast", () => ({ useToast: () => vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (href: string) => {
    throw new Error(href);
  },
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/app/(app)/invoices/_lib/evidence", () => ({}));
vi.mock("@/app/(app)/invoices/_lib/mail", () => ({}));
vi.mock("@/app/(app)/invoices/_components/invoice-form", () => ({
  InvoiceForm: ({
    initial,
    deal,
  }: {
    initial: { title: string; partnerId: string; recipientContactName: string };
    deal: DocumentDeal | null;
  }) => (
    <p>
      {initial.title}/{initial.partnerId}/{deal?.value}/{initial.recipientContactName}
    </p>
  ),
}));
vi.mock("@niho-finance/db", async (importOriginal) => ({
  ...(await importOriginal<typeof DbModule>()),
  getPrismaClient: () => mocks.prisma,
  createInvoiceDraft: mocks.create,
  loadInvoiceFormOptions: () => ({
    partners: [{ id: "p", contactName: "架空 太郎", recipientHonorific: "individual" }],
  }),
  listDocumentPresets: () => ({}),
  getDealProfit: mocks.detail,
  getDealFee: () => null,
  listDealStages: () => [],
  loadDocumentDeal: mocks.read,
}));
const deal: DocumentDeal = {
  options: [
    { id: "a", title: "試作", customer: "架空商事", partnerId: null },
    { id: "b", title: "制作", customer: "架空企画", partnerId: "p" },
  ],
  value: "",
  split: null,
  inherited: null,
};
beforeEach(() => {
  vi.clearAllMocks();
  mocks.enabled = true;
  mocks.role = "owner";
  mocks.access = true;
  mocks.read.mockResolvedValue({ ...deal, title: "制作", partnerId: "p", value: "b" });
});
it("受注の残りを初期値にし、権限と機能を確認する", async () => {
  mocks.order.mockResolvedValue({
    title: "架空の受注",
    partnerId: "p",
    dealId: "b",
    lines: [{ kind: "amount", name: "試作", quantity: "4", orderLineId: "line" }],
    quantities: [],
    revenueDate: "",
    pricesIncludeTax: false,
  });
  mocks.read.mockResolvedValue(deal);
  const page = () =>
    NewInvoicePage({
      params: Promise.resolve({}),
      searchParams: Promise.resolve({ type: "invoice", order: "o" }),
    });
  expect(render(await page())).toContain("架空の受注/p");
  mocks.enabled = false;
  await expect(page()).rejects.toThrow();
  mocks.enabled = true;
  mocks.role = "employee";
  await expect(page()).rejects.toThrow();
  expect(mocks.order).toHaveBeenCalledTimes(1);
});
it("引き継ぎを先頭に置き、取引先の案件を先に出す", () => {
  const field = (data: DocumentDeal | null, copy = false) =>
    render(<DealField deal={data} partnerId="p" value="" onChange={() => {}} copy={copy} />);
  const html = field({ ...deal, inherited: { source: "見積書 Q-0001", deals: ["試作"] } });
  expect(html).toContain("試作（見積書 Q-0001 から引き継ぐ）");
  expect(html.indexOf("この取引先の案件")).toBeLessThan(html.indexOf("ほかの案件"));
  expect(html.indexOf("架空企画")).toBeLessThan(html.indexOf("架空商事"));
  expect(field(deal)).toContain("なし");
  expect(field(null)).toBe("");
  const split = { ...deal, split: deal.options, prefix: "/customers/deals/" };
  expect(field(split)).toContain("額を分けています。変えるときは案件の収支を開いてください");
  expect(field(split)).toContain("/customers/deals/b");
  expect(field(split)).not.toContain("<select");
  expect(field(split, true)).toContain("元の書類と同じ割合で付けます");
});
it.each([
  [false, "owner", true],
  [true, "viewer", true],
  [true, "employee", true],
  [true, "accountant", false],
] as const)("切・権限なしで読み取りと保存を拒む %s %s %s", async (enabled, role, access) => {
  mocks.enabled = enabled;
  mocks.role = role;
  mocks.access = access;
  expect(await documentDeal(mocks.prisma as never, {})).toBeNull();
  expect(await DocumentDealPanel({ kind: "invoice", id: "i" })).toBeNull();
  expect(await createInvoiceDraftAction({}, "b")).toMatchObject({ ok: false });
  expect(mocks.read).not.toHaveBeenCalled();
  expect(mocks.panel).not.toHaveBeenCalled();
  expect(mocks.save).not.toHaveBeenCalled();
  expect(mocks.create).not.toHaveBeenCalled();
});
it("案件から開くと件名・宛先・案件を入れ、発注書では宛先を空にする", async () => {
  const page = async (type: string) =>
    render(
      await NewInvoicePage({
        searchParams: Promise.resolve({ type, deal: "b" }),
        params: Promise.resolve({}),
      }),
    );
  const html = await page("invoice");
  expect(html).toContain("制作/p/b/架空 太郎");
  expect(html).toContain("/customers/deals/b");
  expect(await page("quote")).toContain("制作/p/b");
  expect(await page("purchase_order")).toContain("制作//b/<");
  mocks.access = false;
  mocks.role = "accountant";
  expect(await page("invoice")).not.toContain("制作");
});
it("書類の種類と宛先の初期値を出し分ける", () => {
  const options = {
    invoicing: true,
    payables: true,
    partnerId: null as string | null,
    partners: [
      { id: "p", name: "Ａ Ｂ社", isActive: true },
      { id: "q", name: "別会社", isActive: true },
    ],
  };
  const props = { dealId: "a", customer: "ab社", options };
  const sheet = (changes: Partial<typeof options>) =>
    render(
      <DocumentSheet
        type={changes.invoicing === false ? "purchase_order" : "invoice"}
        {...props}
        options={{ ...options, ...changes }}
        close={() => {}}
      />,
    );
  expect(sheet({ payables: false })).toContain("Ａ Ｂ社");
  expect(sheet({ payables: false })).not.toContain("発注書");
  expect(sheet({ partnerId: "q" })).toContain("別会社");
  expect(sheet({ partners: [] })).toContain("ab社");
  expect(sheet({ invoicing: false })).toContain("発注先は次の画面で選びます");
  expect(sheet({ invoicing: false })).not.toContain("宛先");
  expect(sheet({})).not.toContain("documentType");
});
it("見積書を指定して受注追加を開く", async () => {
  const result = {
    deal: {
      id: "b",
      customer: { id: "c", name: "架空企画" },
      title: "制作",
      completed: true,
      order: 100n,
      sales: 0n,
      cost: 0n,
      gross: 0n,
      outstanding: 0n,
      purchase: 0n,
      forecastSales: 0n,
      forecastCost: 0n,
      forecast: 0n,
      budget: { sales: null, labour: null, expenses: null, cost: null, gross: null },
      breakdown: { sales: 0n, outstanding: 0n, expenses: 0n, labour: 0n },
    },
    rows: [],
    quotes: [{ id: "q", title: "見積", basis: 100n, tax: 10n, number: "Q-0001" }],
    orders: [],
    items: [],
    others: [],
    plan: null,
  } as unknown as DealProfitDetail;
  mocks.detail.mockResolvedValue(result);
  await expect(
    DealProfitPage({
      params: Promise.resolve({ id: "b" }),
      searchParams: Promise.resolve({ quote: "q" }),
    }),
  ).rejects.toThrow("/customers/deals/b/orders/new?quote=q");
});
