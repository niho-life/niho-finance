// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { statementsFilterSchema } from "@niho-finance/db";
import { statementsHref, statementsQuery } from "../app/(app)/statements/_components/list-query";
import {
  bulkTargets,
  type ClientStatementRow,
  type StatementOptions,
} from "../app/(app)/statements/_components/model";
import { BulkRegisterSheet } from "../app/(app)/statements/_components/bulk-register-sheet";
import { periodPresets } from "@/lib/period-presets";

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

it("混在時は方向を選ぶまで登録対象がない", () => {
  expect(bulkTargets(rows, options.fiscalYears, "").targets).toHaveLength(0);
  const selected = bulkTargets(rows, options.fiscalYears, "out");
  expect(selected.targets.map((item) => item.id)).toEqual(["a", "b"]);
  expect(Object.fromEntries(selected.excluded)).toEqual({
    入金: 1,
    "照合候補・個別確認": 1,
    "締め済み・期間外": 1,
    登録済み: 1,
    無視: 1,
  });
});

it("シートに対象・除外件数を表示し、科目の既定税区分と補助科目で登録する", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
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
    expect(host.textContent).toContain("登録対象 0 件");
    const select = async (label: string, value: string) => {
      const field = [...host.querySelectorAll("label")]
        .find((item) => item.textContent?.startsWith(label))!
        .querySelector("select")!;
      await act(async () => user.selectOptions(field, value));
    };
    await select("入出金", "out");
    expect(host.textContent).toContain("登録対象 2 件");
    for (const reason of ["無視", "登録済み", "締め済み・期間外", "照合候補・個別確認", "入金"])
      expect(host.textContent).toContain(`除外・${reason} 1 件`);
    expect(host.textContent).not.toContain("セグメント");
    await select("勘定科目", "supplies");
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
    Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
    vi.unstubAllGlobals();
  }
});
