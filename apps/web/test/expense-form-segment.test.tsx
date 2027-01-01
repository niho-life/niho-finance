// @vitest-environment jsdom
import type { EntryFormOptions } from "@niho-finance/db";
import { STANDARD_TAX_RATE_RULES } from "@niho-finance/ledger";
import userEvent from "@testing-library/user-event";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SimpleEntryForm } from "../app/(app)/entries/_components/simple-entry-form";

const { post, save, candidates, push, toast } = vi.hoisted(() => ({
  post: vi.fn(),
  save: vi.fn(),
  candidates: vi.fn(),
  push: vi.fn(),
  toast: vi.fn(),
}));
vi.mock("../app/(app)/expenses/actions", () => ({ loadExpenseEvidenceAction: vi.fn() }));
vi.mock("../app/(app)/entries/actions", () => ({ postSimpleEntryAction: post }));
vi.mock("../app/(app)/expenses/waiting/actions", () => ({
  saveExpenseWaitAction: save,
  loadExpenseWaitCandidatesAction: candidates,
}));
vi.mock("../app/(app)/documents/_components/uploader", () => ({ Uploader: () => null }));
vi.mock("@/components/wallets/default-wallets-button", () => ({
  DefaultWalletsButton: () => null,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, refresh: vi.fn() }) }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => toast }));

const options: EntryFormOptions = {
  fiscalYears: [
    {
      id: "year",
      no: 1,
      startDate: "2026-10-01",
      endDate: "2027-09-30",
      lockedThrough: null,
      status: "open",
      consumptionTax: "general",
      accountingMethod: "tax_inclusive",
      bookOnlySmallEligible: false,
    },
  ],
  wallets: [],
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
  showSegments: true,
  segments: [
    { id: "shop", code: "shop", name: "架空店舗", isActive: true },
    { id: "corporate", code: "corporate", name: "共通", isActive: true },
  ],
  partners: [],
  memoTags: [],
  taxRules: [...STANDARD_TAX_RATE_RULES],
};

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  vi.clearAllMocks();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  vi.unstubAllGlobals();
});

const render = (kind: "unpaid" | "company", consumptionTax: "general" | "exempt" = "general") =>
  act(() =>
    root.render(
      <SimpleEntryForm
        type="expense"
        options={{
          ...options,
          fiscalYears: options.fiscalYears.map((year) => ({ ...year, consumptionTax })),
        }}
        candidates={{
          recentAccounts: { income: [], expense: [], voucher: [] },
          recentPartnerIds: [],
          partnerPresets: {},
        }}
        today="2026-12-20"
        initial={{ accountId: "supplies", amount: "1,100", description: "架空の備品" }}
        guidedPayment={{ kind, ...(kind === "company" ? { walletId: "card" } : {}) }}
      />,
    ),
  );

const segmentLabel = () =>
  [...host.querySelectorAll("label")].find((label) => label.textContent?.startsWith("セグメント"));
const folded = () => host.querySelector("details") as HTMLDetailsElement;

async function submitWith(fieldErrors: Record<string, string>) {
  post.mockReset().mockResolvedValue({ ok: false, error: "入力を確認", fieldErrors });
  const button = host.querySelector<HTMLButtonElement>('button[type="submit"]');
  if (!button) throw new Error("no submit button");
  await act(() => userEvent.click(button));
  expect(post).toHaveBeenCalledOnce();
}

it("shows セグメント as required outside 詳細, with its error in sight", async () => {
  render("unpaid");
  expect(segmentLabel()?.textContent).toBe("セグメント必須");
  expect(folded().contains(segmentLabel() ?? null)).toBe(false);

  await submitWith({ segmentId: "セグメントを選んでください" });
  const alert = host.querySelector('[role="alert"]');
  expect(alert?.textContent).toBe("セグメントを選んでください");
  expect(alert?.closest("details")).toBeNull();
  expect(folded().open).toBe(false);
});

it("leaves セグメント optional while the expense waits for its statement", () => {
  render("company");
  expect(segmentLabel()?.textContent).toBe("セグメント");
});

it("opens 詳細 when the error is inside it", async () => {
  render("unpaid");
  expect(folded().open).toBe(false);
  await submitWith({ taxCategoryCode: "税区分を選んでください" });
  expect(folded().open).toBe(true);
  expect(folded().textContent).toContain("税区分を選んでください");
});

it("shows a 税区分 error above the form in an exempt year, which has no 税区分 field", async () => {
  render("unpaid", "exempt");
  await submitWith({ taxCategoryCode: "税区分を選んでください" });
  const alert = [...host.querySelectorAll('[role="alert"]')].find((item) =>
    item.textContent?.includes("税区分を選んでください"),
  );
  expect(alert).toBeDefined();
  expect(alert?.closest("details")).toBeNull();
});

it("明細候補がなければ保存後に待機中へ移る", async () => {
  render("company");
  save.mockResolvedValue({ ok: true, data: { id: "wait" } });
  candidates.mockResolvedValue({ ok: true, data: { candidates: [] } });
  const button = host.querySelector<HTMLButtonElement>("[data-entry-continue]")!;
  expect(button.textContent).toBe("保存して明細と照合");
  await act(() => userEvent.click(button));
  expect(push).toHaveBeenCalledWith("/actions?category=waiting");
  expect(toast).toHaveBeenCalledWith("明細待ちとして保存しました");
});

it("候補の日付を整え、候補が一つならその明細で記録を主操作にする", async () => {
  render("company");
  save.mockResolvedValue({ ok: true, data: { id: "wait" } });
  const candidate = { id: "one", txnDate: "2026-12-20", description: "架空の備品", amount: "1100" };
  candidates
    .mockResolvedValueOnce({ ok: true, data: { candidates: [candidate] } })
    .mockResolvedValueOnce({
      ok: true,
      data: { candidates: [candidate, { ...candidate, id: "two" }] },
    });
  const button = host.querySelector<HTMLButtonElement>("[data-entry-continue]")!;
  await act(() => userEvent.click(button));
  expect(host.textContent).toContain("2026/12/20");
  expect(button.textContent).toBe("候補を更新");
  const actions = () =>
    [...host.querySelectorAll("button")].filter((item) => item.textContent === "この明細で記録");
  expect(actions()[0]?.className).toContain("bg-primary");
  await act(() => userEvent.click(button));
  expect(actions()).toHaveLength(2);
  expect(actions().every((item) => !item.className.includes("bg-primary"))).toBe(true);
});

it("入力後に別画面へ移るときだけ確認する", async () => {
  render("unpaid");
  const link = host.appendChild(document.createElement("a"));
  link.href = "/entries";
  const follow = () => {
    const event = new MouseEvent("click", { bubbles: true, cancelable: true });
    act(() => {
      link.dispatchEvent(event);
    });
    return event.defaultPrevented;
  };
  const prevent = (event: Event) => event.preventDefault();
  link.addEventListener("click", prevent);
  follow();
  expect(host.querySelector("dialog[open]")).toBeNull();
  await act(() =>
    userEvent.selectOptions(
      host.querySelector<HTMLSelectElement>("select[id$='-segment']")!,
      "shop",
    ),
  );
  expect(follow()).toBe(true);
  expect(host.querySelector("dialog[open]")?.textContent).toContain("未保存の入力があります");
});
