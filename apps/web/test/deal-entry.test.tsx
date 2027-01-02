// @vitest-environment jsdom
// Requires features: customers deal-profit books expenses
import { act } from "react";
import { createRoot } from "react-dom/client";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { suggest } from "@niho-finance/ledger";
import type { Db, DocumentDeal } from "@niho-finance/db";
import { DealField, PurchaseField } from "@/components/entry-deal";
import { documentDeal, saveDocument } from "@/lib/document-deals";
import { UnassignedList } from "@/app/customers/profit/unassigned/list";
import { ReportEditor } from "@/app/me/expenses/report-editor";
import { StatementsList } from "@/app/(app)/statements/_components/statements-list";
import {
  buildLookups,
  type ClientStatementRow,
  type StatementOptions,
} from "@/app/(app)/statements/_components/model";

const register = vi.hoisted(() => vi.fn());
vi.mock("@/app/(app)/statements/actions", () => ({ registerStatementAction: register }));
vi.mock("@/app/(app)/entries/actions", () => ({}));
vi.mock("@/app/(app)/documents/actions", () => ({}));
vi.mock("@/app/(app)/settings/rules/actions", () => ({}));
vi.mock("@/app/me/expenses/actions", () => ({}));
vi.mock("@/app/customers/profit/actions", () => ({}));
vi.mock("@/app/customers/actions", () => ({}));
vi.mock("@/components/partners/actions", () => ({}));
vi.mock("@/lib/authz", () => ({
  currentUser: () => ({ state: "registered", role: "accountant", customerAccess: false }),
}));
vi.mock("@/lib/data", () => ({ loadCompanyFeatures: () => ({ dealProfit: true }) }));
vi.mock("@/features", () => ({
  features: [
    {
      routes: ["customers/profit"],
      dealProfit: {
        visible: (_enabled: boolean, user: { customerAccess: boolean }) => user.customerAccess,
      },
    },
  ],
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => vi.fn() }));
const deal: DocumentDeal = {
  value: "",
  inherited: null,
  split: null,
  options: [{ id: "a", title: "制作", customer: "架空商事", partnerId: "p" }],
  orders: [{ id: "o", title: "発注", partnerId: "p", remaining: 100n, dealIds: ["a"] }],
};
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  register.mockReset();
  host.remove();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});
it("顧客を扱わない経理には欄を出さず、案件付きの登録を断る", async () => {
  const db = {} as Db;
  const options = await documentDeal(db, {});
  act(() => root.render(<DealField deal={options} partnerId="" value="" onChange={() => {}} />));
  expect(host.textContent).toBe("");
  const run = vi.fn();
  await expect(
    saveDocument(db, run, "journal", { actor: "owner@example.com" }, "a"),
  ).rejects.toThrow("この操作はできません");
  expect(run).not.toHaveBeenCalled();
});
it("取引先と案件が一致する発注書を初めに選ぶ", () => {
  const show = (partnerId: string) =>
    act(() => root.render(<PurchaseField deal={deal} partnerId={partnerId} dealId="a" />));
  show("p");
  expect(host.querySelector("select")?.value).toBe("o");
  show("q");
  expect(host.querySelector("select")).toBeNull();
});
it("申請できる案件が無い時は欄を出さない", () => {
  const show = (deals: DocumentDeal["options"]) =>
    act(() =>
      root.render(
        <ReportEditor
          today="2027-01-01"
          types={[
            {
              id: "example",
              name: "架空の費用",
              description: null,
              available: true,
              taxCategoryCode: "purchase_10",
              accountCode: "5300",
              unitPriceTenths: null,
            },
          ]}
          deals={deals}
        />,
      ),
    );
  show([]);
  expect(host.textContent).not.toContain("案件");
  show(deal.options);
  expect(host.textContent).toContain("架空商事 制作");
});
it("案件なしの記録の全選択と金額の合計", async () => {
  const row = {
    id: "x",
    kind: "journal" as const,
    label: "取引",
    title: "架空",
    party: null,
    date: "2027-01-01",
    status: "",
    number: "1",
    purchase: false,
    mixed: false,
    basis: 100n,
    tax: 0n,
    exempt: false,
    needsReview: false,
    linkId: undefined,
    amount: undefined,
    purchaseOrderId: undefined,
    sales: 0n,
    cost: 0n,
    remaining: 0n,
    receivedBill: false,
  };
  act(() =>
    root.render(
      <UnassignedList
        rows={[row, { ...row, id: "y", kind: "invoice", basis: 200n }]}
        deal={deal}
        filter={{ side: "sales", from: row.date, to: row.date, q: "", includeOther: false }}
        next=""
      />,
    ),
  );
  const user = userEvent.setup();
  await act(async () =>
    user.click(host.querySelector<HTMLInputElement>('input[aria-label="表示中の全部を選択"]')!),
  );
  expect(host.textContent).toContain("2 件・300 円");
  await act(async () =>
    user.click(host.querySelector<HTMLInputElement>('input[aria-label="架空を選択"]')!),
  );
  expect(host.textContent).toContain("1 件・200 円");
});
function showStatements() {
  const options: StatementOptions = {
    fiscalYears: [
      {
        id: "y",
        no: 1,
        startDate: "2026-04-01",
        endDate: "2027-03-31",
        lockedThrough: "2026-04-30",
        status: "open",
        consumptionTax: "general",
        accountingMethod: "tax_inclusive",
      },
    ],
    accounts: [
      {
        id: "supplies",
        code: "5330",
        name: "消耗品費",
        kind: "expense",
        group: "sga",
        defaultTaxCategoryCode: "purchase_10",
        defaultSegmentId: null,
        isCashLike: false,
        isActive: true,
      },
    ],
    subAccounts: [],
    taxCategories: [
      {
        code: "purchase_10",
        name: "課税仕入 10%",
        kind: "taxable",
        direction: "purchase",
        isActive: true,
      },
    ],
    partners: [],
    segments: [],
    showSegments: false,
    wallets: [],
  };
  const line = {
    id: "x",
    walletId: "bank",
    txnDate: "2026-05-01" as const,
    amount: -1100n,
    descriptionRaw: "文具",
    counterpartyRaw: null,
  };
  const suggestion = suggest(line, {
    accounts: buildLookups(options).accounts,
    partners: [],
    wallets: new Map(),
    candidates: [],
    history: new Map(),
    rules: [],
  });
  const rows: ClientStatementRow[] = ["x", "y"].map((id) => ({
    ...line,
    id,
    amount: "-1100",
    walletName: "架空銀行",
    walletKind: "bank",
    walletActive: true,
    status: "pending",
    note: null,
    ignoredReason: null,
    autoPosted: false,
    rule: null,
    hasDocument: false,
    entry: null,
    suggestion,
    recurring: null,
    candidates: [],
    error: null,
  }));
  register.mockResolvedValue({
    ok: true,
    data: { entry: { id: "entry", no: 1 }, transactionIds: [] },
  });
  act(() =>
    root.render(
      <StatementsList
        rows={rows}
        deal={deal}
        status="pending"
        options={options}
        thisYear={2026}
        empty={null}
      />,
    ),
  );
  const user = userEvent.setup();
  const click = async (selector: string, text: string) => {
    const button = [...host.querySelectorAll<HTMLButtonElement>(selector)].find(
      (b) => b.textContent === text,
    )!;
    await act(async () => user.click(button));
  };
  return {
    click,
    all: () =>
      act(async () => user.click(host.querySelector<HTMLInputElement>('input[type="checkbox"]')!)),
    choose: () =>
      act(async () =>
        user.selectOptions(host.querySelector('dialog option[value="a"]')!.closest("select")!, "a"),
      ),
  };
}
const sent = () => register.mock.calls.map((args: unknown[]) => [args[0], args[3]]);
it("まとめて登録では全行に同じ案件を送る", async () => {
  const { click, all, choose } = showStatements();
  await all();
  await click('[role="region"] button', "登録");
  await choose();
  await click("dialog button", "登録");
  expect(sent()).toEqual([
    ["x", "a"],
    ["y", "a"],
  ]);
  expect(register.mock.calls[0]?.[1]).not.toHaveProperty("dealId");
});
it("一覧に反映した案件は、行に出て、登録するときに送る", async () => {
  const { click, all, choose } = showStatements();
  await click("button", "消耗品費");
  await choose();
  await click("dialog button", "一覧に反映");
  expect(host.textContent).toContain("案件 制作");
  await all();
  await click('[role="region"] button', "登録");
  await click("dialog button", "登録");
  expect(sent()).toEqual([
    ["x", "a"],
    ["y", undefined],
  ]);
});
