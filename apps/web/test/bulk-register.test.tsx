// @vitest-environment jsdom
import { suggest } from "@niho-finance/ledger";
import { act } from "react";
import { createRoot } from "react-dom/client";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { statementsFilterSchema } from "@niho-finance/db";
import { statementsHref, statementsQuery } from "../app/(app)/statements/_components/list-query";
import {
  accountReason,
  buildLookups,
  bulkTargets,
  initialDraft,
  type ClientStatementRow,
  type StatementOptions,
} from "../app/(app)/statements/_components/model";
import { BulkRegisterSheet } from "../app/(app)/statements/_components/bulk-register-sheet";
import { StatementsList } from "../app/(app)/statements/_components/statements-list";
import { periodPresets } from "@/lib/period-presets";

vi.mock("../app/(app)/statements/actions", () => ({}));
vi.mock("../app/(app)/settings/rules/actions", () => ({}));
vi.mock("../app/(app)/documents/actions", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => vi.fn() }));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});

afterEach(() => {
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  vi.unstubAllGlobals();
});

const options: StatementOptions = {
  fiscalYears: [
    {
      id: "year",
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
  subAccounts: [{ id: "sub", accountId: "supplies", name: "事務用品", isActive: true }],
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
function row(id: string, values: Partial<ClientStatementRow> = {}): ClientStatementRow {
  return {
    id,
    walletId: "bank",
    walletName: "架空銀行",
    walletKind: "bank",
    walletActive: true,
    txnDate: "2026-05-01",
    amount: "-1100",
    descriptionRaw: "明細",
    counterpartyRaw: null,
    status: "pending",
    note: null,
    ignoredReason: null,
    autoPosted: false,
    rule: null,
    hasDocument: false,
    entry: null,
    suggestion: null,
    recurring: null,
    candidates: [],
    error: null,
    ...values,
  };
}
const rows = [
  row("a"),
  row("b"),
  row("c", { amount: "3000" }),
  row("d", { bulkMatch: true }),
  row("e", { txnDate: "2026-04-30" }),
  row("f", { status: "registered" }),
  row("g", { status: "ignored" }),
];

it("期間をページ送りと状態変更に引き継ぐ", () => {
  const presets = periodPresets("2027-01-12", options.fiscalYears[0]!);
  expect(presets.last_month).toEqual({ from: "2026-12-01", to: "2026-12-31" });
  expect(presets.this_year).toEqual({ from: "2026-04-01", to: "2027-03-31" });
  const filters = statementsFilterSchema.parse({
    from: "2026-04-30",
    to: "2026-05-01",
    batch: "batch",
    wallet: "bank",
    page: "2",
  });
  expect(statementsQuery(filters)).toBe(
    "from=2026-04-30&to=2026-05-01&batch=batch&wallet=bank&page=2",
  );
  expect(statementsHref({ ...filters, status: "registered", page: 1 })).toBe(
    "/statements?from=2026-04-30&to=2026-05-01&batch=batch&wallet=bank&status=registered",
  );
  expect(statementsFilterSchema.parse({ from: "2026-02-30" }).from).toBeNull();
});

it("入出金が混ざる選択は、件数の多い方から始めて切り替えられる", () => {
  const first = bulkTargets(rows, options.fiscalYears, "");
  expect(first.direction).toBe("out");
  expect(first.counts).toEqual({ in: 1, out: 2 });
  expect(first.targets.map((item) => item.id)).toEqual(["a", "b"]);
  expect(Object.fromEntries(first.excluded)).toEqual({
    "照合候補・個別確認": 1,
    "締め済み・期間外": 1,
    登録済み: 1,
    無視: 1,
  });
  expect(bulkTargets(rows, options.fiscalYears, "in").targets.map((item) => item.id)).toEqual([
    "c",
  ]);
});

it("シートに対象・除外件数を表示し、科目の既定税区分と補助科目で登録する", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const submit = vi.fn();
  const user = userEvent.setup();
  try {
    act(() =>
      root.render(
        <BulkRegisterSheet rows={rows} options={options} onSubmit={submit} onClose={() => {}} />,
      ),
    );
    const select = async (label: string, value: string) => {
      const target = [...host.querySelectorAll("label")].find((item) =>
        item.textContent?.startsWith(label),
      )!;
      const field = host.querySelector<HTMLSelectElement>(`[id="${target.htmlFor}"]`)!;
      await act(async () => user.selectOptions(field, value));
    };
    const direction = (value: string) =>
      host.querySelector<HTMLInputElement>(`input[type="radio"][value="${value}"]`)!;
    expect(direction("out").checked).toBe(true);
    expect(host.textContent).toContain("2 件を登録する");
    await act(async () => user.click(direction("in")));
    expect(host.textContent).toContain("1 件を登録する");
    await act(async () => user.click(direction("out")));
    for (const reason of ["無視", "登録済み", "締め済み・期間外", "照合候補・個別確認"])
      expect(host.textContent).toContain(`${reason} 1 件`);
    expect(host.textContent).not.toContain("セグメント");
    await select("科目", "supplies");
    await select("補助科目", "sub");
    await act(async () => user.click(host.querySelector('button[type="submit"]')!));
    expect(submit).toHaveBeenCalledWith(
      expect.objectContaining({
        rows: rows.slice(0, 2),
        taxCategoryCode: "purchase_10",
        subAccountId: "sub",
      }),
    );
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("科目の根拠をチップと登録の内容に表示し、科目を変えると消す", async () => {
  const lookups = buildLookups(options);
  const suggestion = suggest(
    {
      id: "line",
      walletId: "bank",
      txnDate: "2026-05-01",
      amount: -1100n,
      descriptionRaw: "文具",
      counterpartyRaw: null,
    },
    {
      accounts: lookups.accounts,
      partners: [],
      wallets: new Map(),
      candidates: [],
      history: new Map(),
      rules: [],
    },
  );
  const item = row("line", { suggestion, descriptionRaw: "文具" });
  const draft = initialDraft(item);
  const reason = "一般的な摘要「文具」";
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const user = userEvent.setup();
  try {
    act(() =>
      root.render(
        <StatementsList
          rows={[item, row("other", { suggestion }), row("empty")]}
          status="pending"
          options={options}
          thisYear={2026}
          empty={null}
        />,
      ),
    );
    const chip = container.querySelector<HTMLButtonElement>(`button[title="${reason}"]`);
    expect(chip?.getAttribute("aria-label")).toContain(reason);
    expect(chip?.className).toContain("border-dashed");
    expect(container.textContent).not.toContain(reason);
    await act(async () => user.click(chip!));
    const select = container.querySelector<HTMLSelectElement>("select[id$='-account']")!;
    expect(document.getElementById(select.getAttribute("aria-describedby")!)?.textContent).toBe(
      reason,
    );
    await act(async () => user.selectOptions(select, ""));
    expect(container.textContent).not.toContain(reason);
    expect(select.hasAttribute("aria-describedby")).toBe(false);
    const click = async (selector: string, text: string) => {
      const button = [...container.querySelectorAll<HTMLButtonElement>(selector)].find(
        (element) => element.textContent === text,
      )!;
      await act(async () => user.click(button));
    };
    await click("dialog button", "キャンセル");
    await act(async () =>
      user.click(container.querySelector<HTMLInputElement>('input[type="checkbox"]')!),
    );
    await click('[role="region"] button', "登録");
    expect(container.querySelector("dialog[open]")?.textContent).toContain(
      "うち 2 件は一般的な摘要からの候補です",
    );
  } finally {
    act(() => root.unmount());
    container.remove();
  }
  const legacy = { ...suggestion, accountEvidence: undefined };
  expect(accountReason({ suggestion: legacy }, draft)).toBeUndefined();
});
