// @vitest-environment jsdom
import { ActionList } from "../app/(app)/actions/action-list";
import { actionQuery } from "@/lib/action-center-view";
import { EditDialog } from "../app/(app)/statements/_components/row-dialogs";
import { EntriesFilter } from "../app/(app)/entries/_components/entries-filter";
import type { ActionItem } from "@niho-finance/db";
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
  fillSplitRemainder,
  primaryPlan,
  type ClientStatementRow,
  type StatementOptions,
} from "../app/(app)/statements/_components/model";
import { templateVoucherDraft } from "../app/(app)/entries/_components/voucher-draft";
import { VoucherForm } from "../app/(app)/entries/_components/voucher-form";
import { RuleSheet } from "../app/(app)/settings/rules/rule-sheet";
import { emptyRuleValues } from "../app/(app)/settings/rules/rule-values";
import { BulkRegisterSheet } from "../app/(app)/statements/_components/bulk-register-sheet";
import { StatementsList } from "../app/(app)/statements/_components/statements-list";
import { periodPresets } from "@/lib/period-presets";

vi.mock("../app/(app)/entries/actions", () => ({}));
const register = vi.hoisted(() => vi.fn());
vi.mock("../app/(app)/statements/actions", () => ({ registerStatementAction: register }));
vi.mock("../app/(app)/settings/rules/actions", () => ({}));
vi.mock("../app/(app)/documents/actions", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => vi.fn() }));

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
    expect(container.querySelector("dialog[open]")?.textContent).toContain("一覧に反映");
    await click("dialog button", "キャンセル");
    await act(async () =>
      user.click(container.querySelector<HTMLInputElement>('input[type="checkbox"]')!),
    );
    expect(container.querySelector('[aria-label="選択した明細"]')).not.toBeNull();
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

it("正の残額が一つだけのときに埋め、差引の手数料も扱う", () => {
  const blank = { amount: "" };
  const first = { amount: "1,200" };
  expect(fillSplitRemainder([blank, blank], -1500n)).toEqual([blank, blank]);
  expect(fillSplitRemainder([first, blank], -1500n)[1]?.amount).toBe("300");
  expect(fillSplitRemainder([first, blank], -1000n)[1]?.amount).toBe("");
  expect(fillSplitRemainder([first, { amount: "", side: "debit" }], 1000n)[1]?.amount).toBe("200");
  expect(fillSplitRemainder([first, { amount: "90" }], -1500n)[1]?.amount).toBe("90");
});

const templateLine = {
  unavailable: [],
  side: "debit" as const,
  accountId: "supplies",
  subAccountId: "sub",
  taxCategoryCode: "purchase_10",
  partnerId: null,
  segmentId: null,
  description: "架空の支払",
  amount: "100",
  taxAmount: "9",
};
const template = {
  id: "split",
  name: "架空の返済",
  body: {
    description: "返済",
    accountingMethod: "tax_inclusive" as const,
    entryDate: "2026-05-01" as const,
    lines: [
      templateLine,
      { ...templateLine, amount: null, taxAmount: null },
      {
        ...templateLine,
        side: "credit" as const,
        accountId: "bank-account",
        taxCategoryCode: "na",
        subAccountId: null,
        amount: null,
        taxAmount: null,
      },
    ],
  },
};

it("伝票に今日と保存金額を入れて最初の空欄へ移る", () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    const voucherOptions = {
      ...options,
      fiscalYears: [
        ...options.fiscalYears,
        {
          ...options.fiscalYears[0]!,
          id: "next",
          startDate: "2027-04-01" as const,
          endDate: "2028-03-31" as const,
          accountingMethod: "tax_exclusive" as const,
        },
      ],
      memoTags: [],
      taxRules: [],
    };
    const initial = templateVoucherDraft(template.body, voucherOptions, "2026-05-06");
    act(() =>
      root.render(
        <VoucherForm
          options={voucherOptions}
          initial={initial}
          template={template}
          today="2026-05-06"
          kinds={["normal"]}
          mode={{ kind: "new" }}
          focusAmount
        />,
      ),
    );
    expect(container.querySelector<HTMLInputElement>("input[id$='-date']")?.value).toBe(
      "2026-05-06",
    );
    const amounts = container.querySelectorAll<HTMLInputElement>("input[id$='-amount']");
    expect([...amounts].map((input) => input.value)).toEqual(["100", "", ""]);
    expect(document.activeElement).toBe(amounts[1]);

    const type = (input: HTMLInputElement, value: string) =>
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          input,
          value,
        );
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    const date = container.querySelector<HTMLInputElement>("input[id$='-date']")!;
    const values = () =>
      [...container.querySelectorAll<HTMLInputElement>("input[id$='-amount']")].map(
        (input) => input.value,
      );
    // 税抜経理の期では、税込の保存金額を使わない。
    type(date, "2027-05-06");
    expect(values()).toEqual(["", "", ""]);
    type(date, "2026-05-07");
    expect(values()).toEqual(["100", "", ""]);
    type(container.querySelectorAll<HTMLInputElement>("input[id$='-amount']")[2]!, "200");
    type(date, "2026-05-08");
    expect(values()).toEqual(["100", "", "200"]);
    type(date, "2027-05-06");
    expect(values()).toEqual(["", "", ""]);
    // 日付の入力の途中で別の期や期間の外を通っても、入力した金額は戻る。
    type(date, "0002-05-06");
    type(date, "2026-05-09");
    expect(values()).toEqual(["100", "", "200"]);
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});

it("分割の候補は科目の代わりに表示し、Enter から金額を入力して残額を修正できる", async () => {
  const wallet = {
    id: "bank",
    name: "架空銀行",
    kind: "bank" as const,
    accountId: "bank-account",
    accountCode: "1100",
    accountName: "普通預金",
    accountKind: "asset" as const,
    subAccountId: null,
    subAccountName: null,
    defaultSegmentId: null,
    isActive: true,
  };
  const choices = { ...options, wallets: [wallet], entryTemplates: [template] };
  const suggestion = suggest(
    {
      id: "one",
      walletId: "bank",
      amount: -1100n,
      txnDate: "2026-05-01",
      descriptionRaw: "返済",
      counterpartyRaw: null,
    },
    {
      ...buildLookups(choices),
      partners: [],
      history: new Map(),
      candidates: [],
      rules: [
        {
          id: "rule",
          walletId: "bank",
          match: {
            descriptionContains: "返済",
            descriptionRegex: null,
            counterpartyContains: null,
            sign: "out",
            amountMin: null,
            amountMax: null,
          },
          priority: 0,
          autoPost: true,
          action: {
            mode: "suggest",
            splitTemplateId: template.id,
            accountId: null,
            partnerId: null,
            segmentId: null,
            taxCategoryCode: null,
            descriptionTemplate: null,
            transferToWalletId: null,
            ignoredReason: null,
          },
          splitTemplate: { name: template.name, lines: template.body.lines },
        },
      ],
    },
  );
  expect(suggestion.autoPost).toBe(false);
  const item = row("one", { suggestion });
  expect(primaryPlan(item, initialDraft(item), buildLookups(options))).toEqual({ kind: "split" });
  expect(primaryPlan(item, { ...initialDraft(item), edited: true }, buildLookups(options))).toEqual(
    {
      kind: "edit",
      focus: "account",
    },
  );
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const user = userEvent.setup();
  try {
    act(() =>
      root.render(
        <StatementsList
          rows={[item]}
          status="pending"
          options={choices}
          thisYear={2026}
          empty={null}
        />,
      ),
    );
    expect(container.textContent).toContain("分割: 架空の返済");
    expect(container.textContent).not.toContain("科目を選ぶ");
    const target = container.querySelector<HTMLElement>("[tabindex='0']")!;
    act(() => target.focus());
    await act(async () => user.keyboard("{Enter}"));
    const fields = container.querySelectorAll<HTMLInputElement>("dialog input[aria-label*='金額']");
    expect([...fields].map((input) => input.value)).toEqual(["", ""]);
    await act(async () => user.type(fields[0]!, "250"));
    expect(fields[1]?.value).toBe("850");
    await act(async () => user.clear(fields[1]!));
    await act(async () => user.type(fields[1]!, "800"));
    expect(container.querySelector<HTMLButtonElement>("dialog button[type=submit]")?.disabled).toBe(
      true,
    );
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});

it("候補の分割テンプレートと科目を切り替え、自動登録は表示しない", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const user = userEvent.setup();
  try {
    act(() =>
      root.render(
        <RuleSheet
          rule={null}
          initial={{ ...emptyRuleValues(), mode: "suggest", accountId: "supplies" }}
          options={{ ...options, entryTemplates: [template] }}
          showSegments={false}
          onClose={vi.fn()}
        />,
      ),
    );
    const select = container.querySelector<HTMLSelectElement>("select[id$='-split']")!;
    expect(container.querySelector("select[id$='-accountId']")).not.toBeNull();
    await act(async () => user.selectOptions(select, template.id));
    expect(container.querySelector("select[id$='-accountId']")).toBeNull();
    expect(container.querySelector("[role='switch']")).toBeNull();
    await act(async () => user.selectOptions(select, ""));
    expect(container.querySelector<HTMLSelectElement>("select[id$='-accountId']")?.value).toBe("");
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});

it("必須のセグメントを選ぶまで個別確認にし、登録を止める", async () => {
  const item = row("one");
  const draft = { ...initialDraft(item), accountId: "supplies", taxCategoryCode: "purchase_10" };
  const required = {
    ...options,
    showSegments: true,
    segments: [{ id: "shop", code: "shop", name: "架空店舗", isActive: true }],
  };
  const lookups = buildLookups(required);
  expect(primaryPlan(item, draft, lookups)).toEqual({ kind: "edit", focus: "segment" });
  expect(primaryPlan(item, draft, buildLookups(options))).toEqual({ kind: "register" });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const submit = vi.fn();
  const user = userEvent.setup();
  try {
    act(() =>
      root.render(
        <EditDialog
          row={item}
          draft={draft}
          focus="segment"
          errors={null}
          options={required}
          lookups={lookups}
          thisYear={2026}
          onCancel={vi.fn()}
          onRegister={submit}
        />,
      ),
    );
    expect(host.textContent).toContain("セグメント必須");
    expect(host.textContent).not.toContain("一覧に反映");
    const segment = host.querySelector<HTMLSelectElement>("select[id$='-segment']")!;
    await user.click(host.querySelector<HTMLButtonElement>("button[type=submit]")!);
    expect(submit).not.toHaveBeenCalled();
    expect(host.textContent).toContain("セグメントを選んでください");
    expect(document.activeElement).toBe(segment);
    await user.selectOptions(segment, "shop");
    await user.click(host.querySelector<HTMLButtonElement>("button[type=submit]")!);
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({ segmentId: "shop" }));
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

function actionList(item: ActionItem, complete = vi.fn(), reopen = vi.fn()) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  act(() =>
    root.render(
      <ActionList
        rows={[item]}
        statements={[row("one")]}
        options={options}
        today="2027-01-02"
        thisYear={2027}
        initialItem={item.key}
        query={actionQuery({})}
        nextPageItem=""
        previousPageItem=""
        empty={null}
        completeCalendarItem={complete}
        reopenCalendarItem={reopen}
      />,
    ),
  );
  return {
    host,
    close: () => {
      act(() => root.unmount());
      host.remove();
    },
  };
}

it("期限は題から開き、完了を Z で取り消せる", async () => {
  const complete = vi.fn().mockResolvedValue({ ok: true, data: null });
  const reopen = vi.fn().mockResolvedValue({ ok: true, data: null });
  const { host, close } = actionList(
    {
      key: "deadline:a",
      kind: "deadline",
      category: "deadline",
      date: "2026-12-25",
      title: "架空の届出",
      status: "未完了",
      label: "完了にする",
      calendarId: "a",
      href: "/closing?tab=deadlines#deadline-a",
    },
    complete,
    reopen,
  );
  try {
    expect(host.querySelector("a")?.getAttribute("href")).toBe("/closing?tab=deadlines#deadline-a");
    expect(host.querySelector(".num")?.textContent).toBe("2026/12/25");
    await act(() => userEvent.click(host.querySelector("li button")!));
    expect(complete).toHaveBeenCalledWith("a");
    expect(host.textContent).toContain("「架空の届出」を完了にしました");
    await act(() => userEvent.keyboard("z"));
    expect(reopen).toHaveBeenCalledWith("a");
    expect(host.textContent).toContain("完了にする");
  } finally {
    close();
  }
});

it("要対応で登録に失敗しても主操作と E で入力と理由を再表示する", async () => {
  register.mockResolvedValue({ ok: false, error: "締め済み", fieldErrors: {} });
  const { host, close } = actionList({
    key: "statement:one",
    kind: "statement",
    category: "record",
    date: "2026-05-01",
    title: "明細",
    status: "証憑なし",
    label: "記録",
    statementId: "one",
  });
  const user = userEvent.setup();
  const main = () => host.querySelector<HTMLButtonElement>("li button")!;
  const description = () => host.querySelector<HTMLInputElement>("dialog [id$='-description']")!;
  try {
    await user.click(main());
    await user.selectOptions(
      host.querySelector<HTMLSelectElement>("dialog select[id$='-account']")!,
      "supplies",
    );
    await user.clear(description());
    await user.type(description(), "架空の備品");
    await user.click(host.querySelector<HTMLButtonElement>("dialog button[type=submit]")!);
    expect(host.querySelector("li [role=alert]")?.textContent).toBe("締め済み");
    await user.click(main());
    expect(description().value).toBe("架空の備品");
    expect(host.querySelector("dialog[open]")?.textContent).toContain("締め済み");
    await user.click(
      [...host.querySelectorAll("dialog button")].find(
        (button) => button.textContent === "キャンセル",
      )!,
    );
    act(() => host.querySelector("li")!.focus());
    await user.keyboard("e");
    expect(description().value).toBe("架空の備品");
    expect(host.querySelector("dialog[open]")?.textContent).toContain("締め済み");
  } finally {
    close();
  }
});

it("取引の絞り込みは期間と検索以外の選択を数える", () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    act(() =>
      root.render(
        <EntriesFilter
          values={{
            from: "",
            to: "",
            q: "架空",
            account: "a",
            partner: "",
            segment: "",
            tag: "",
            minimum: "",
            maximum: "",
            evidence: "",
            status: "all",
          }}
          presets={{
            this_month: { from: "", to: "" },
            last_month: { from: "", to: "" },
            this_year: null,
          }}
          accounts={[]}
          partners={[]}
          segments={[]}
          tags={[]}
          filtered
        />,
      ),
    );
    expect(host.querySelector("details")?.open).toBe(true);
    expect(host.querySelector("summary")?.textContent).toBe("絞り込み（2）");
    expect(host.querySelector("details [name=q]")).toBeNull();
    expect(host.querySelector("details [name=status]")).not.toBeNull();
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("入金候補の照合リンクを保ち、その他から明細を編集する", async () => {
  const { host, close } = actionList({
    key: "deposit:one",
    kind: "deposit",
    category: "sales",
    title: "架空の入金",
    date: "2026-12-25",
    label: "入金に充てる",
    status: "売掛金の入金候補",
    statementId: "one",
    href: "/sales/invoices/apply?statement=one",
  });
  try {
    expect(host.querySelector("li a")?.textContent).toBe("入金に充てる");
    await act(() => userEvent.click(host.querySelector("li button[aria-haspopup=menu]")!));
    const edit = [...host.querySelectorAll("button")].find(
      (button) => button.textContent === "ほかの入金として記録",
    )!;
    await act(() => userEvent.click(edit));
    expect(host.querySelector("dialog[open]")?.textContent).toContain("登録の内容");
  } finally {
    close();
  }
});
