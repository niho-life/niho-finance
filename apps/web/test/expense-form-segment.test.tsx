// @vitest-environment jsdom
import type { EntryFormOptions } from "@niho-finance/db";
import { STANDARD_TAX_RATE_RULES } from "@niho-finance/ledger";
import userEvent from "@testing-library/user-event";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SimpleEntryForm } from "../app/(app)/entries/_components/simple-entry-form";

const post = vi.hoisted(() => vi.fn());
vi.mock("../app/(app)/expenses/actions", () => ({ loadExpenseEvidenceAction: vi.fn() }));
vi.mock("../app/(app)/entries/actions", () => ({ postSimpleEntryAction: post }));
vi.mock("../app/(app)/expenses/waiting/actions", () => ({}));
vi.mock("../app/(app)/documents/_components/uploader", () => ({ Uploader: () => null }));
vi.mock("@/components/wallets/default-wallets-button", () => ({
  DefaultWalletsButton: () => null,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => vi.fn() }));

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
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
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
