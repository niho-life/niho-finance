// @vitest-environment jsdom
import type { EntryFormOptions } from "@niho-finance/db";
import { STANDARD_TAX_RATE_RULES } from "@niho-finance/ledger";
import userEvent from "@testing-library/user-event";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ExpenseClaimForm } from "../app/(app)/expenses/_components/expense-claim-form";
import { withoutFieldErrors, type ActionError } from "../lib/action-types";

const submit = vi.hoisted(() => vi.fn());
vi.mock("../app/(app)/expenses/actions", () => ({ submitExpenseClaimAction: submit }));
vi.mock("../app/(app)/documents/_components/uploader", () => ({ Uploader: () => null }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => vi.fn() }));

const account = (id: string, name: string) =>
  ({
    id,
    code: id,
    name,
    kind: "expense",
    group: "sga",
    defaultTaxCategoryCode: null,
    defaultSegmentId: null,
    note: null,
    isActive: true,
  }) as unknown as EntryFormOptions["accounts"][number];

const options: EntryFormOptions = {
  fiscalYears: [],
  wallets: [],
  accounts: [
    account("5410", "旅費交通費"),
    account("5420", "新聞図書費"),
    account("5430", "図書費"),
  ],
  subAccounts: [],
  taxCategories: [],
  showSegments: false,
  segments: [],
  partners: [],
  memoTags: [],
  taxRules: [...STANDARD_TAX_RATE_RULES],
};

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  submit.mockReset();
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  act(() =>
    root.render(
      <ExpenseClaimForm
        claimants={[{ id: "me", label: "架空 花子" }]}
        defaultClaimantId="me"
        options={options}
        accounts={options.accounts}
        inbox={[]}
        ownerWalletId={null}
        today="2026-12-20"
      />,
    ),
  );
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const field = (label: string) => {
  const id = [...container.querySelectorAll("label")].find((node) =>
    node.textContent?.startsWith(label),
  )?.htmlFor;
  return container.querySelector<HTMLInputElement>(`[id="${id}"]`)!;
};

describe("the account search (11 §4.5)", () => {
  it("takes the only match, or the exact name, with Enter and does not send the form", async () => {
    const user = userEvent.setup();
    await user.type(field("科目"), "交通{Enter}");
    expect(field("科目").value).toBe("旅費交通費");

    await user.clear(field("科目"));
    await user.type(field("科目"), "図書費{Enter}");
    expect(field("科目").value).toBe("図書費");
    expect(container.querySelector('[role="listbox"]')).toBeNull();

    await user.clear(field("科目"));
    await user.type(field("科目"), "図書{Enter}");
    expect(field("科目").value).toBe("図書");
    expect(container.querySelectorAll('[role="option"]')).toHaveLength(2);
    expect(submit).not.toHaveBeenCalled();
  });
});

describe("the errors of a save", () => {
  it("leave with the field that was corrected", async () => {
    submit.mockResolvedValue({
      ok: false,
      error: "入力を確かめてください",
      fieldErrors: { accountId: "科目を選んでください", amount: "金額を入力してください" },
      formError: null,
    } satisfies ActionError);
    const user = userEvent.setup();
    await user.click(
      [...container.querySelectorAll("button")].find((button) => button.type === "submit")!,
    );
    expect(container.textContent).toContain("科目を選んでください");

    await user.type(field("科目"), "交通{Enter}");
    expect(container.textContent).not.toContain("科目を選んでください");
    expect(container.textContent).toContain("金額を入力してください");

    await user.type(field("金額"), "900");
    expect(container.textContent).not.toContain("金額を入力してください");
    expect(container.textContent).not.toContain("入力を確かめてください");
  });

  it("keep what belongs to no field", () => {
    const error: ActionError = {
      ok: false,
      error: "締めた期間です",
      fieldErrors: { amount: "金額を入力してください" },
      formError: "締めた期間です",
    };
    expect(withoutFieldErrors(error, ["amount"])).toEqual({ ...error, fieldErrors: {} });
    expect(withoutFieldErrors(error, ["partnerId"])).toBe(error);
    expect(withoutFieldErrors(null, ["amount"])).toBeNull();
  });
});
