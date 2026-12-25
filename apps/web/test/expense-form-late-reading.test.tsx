// @vitest-environment jsdom
import type { EntryFormOptions } from "@niho-finance/db";
import { STANDARD_TAX_RATE_RULES } from "@niho-finance/ledger";
import userEvent from "@testing-library/user-event";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExpenseEvidenceSelection } from "../app/(app)/expenses/actions";
import { SimpleEntryForm } from "../app/(app)/entries/_components/simple-entry-form";
import { ExpenseClaimForm } from "../app/(app)/expenses/_components/expense-claim-form";

vi.mock("../app/(app)/expenses/actions", () => ({}));
vi.mock("../app/(app)/entries/actions", () => ({}));
vi.mock("../app/(app)/expenses/waiting/actions", () => ({}));
vi.mock("../app/(app)/documents/_components/uploader", () => ({ Uploader: () => null }));
vi.mock("@/components/wallets/default-wallets-button", () => ({
  DefaultWalletsButton: () => null,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => vi.fn() }));

const options: EntryFormOptions = {
  fiscalYears: [],
  wallets: [],
  accounts: [
    {
      id: "books",
      code: "5420",
      name: "新聞図書費",
      kind: "expense",
      group: "sga",
      defaultTaxCategoryCode: null,
      defaultSegmentId: null,
      note: null,
      isActive: true,
    } as unknown as EntryFormOptions["accounts"][number],
  ],
  subAccounts: [],
  taxCategories: [],
  showSegments: false,
  segments: [],
  partners: [],
  memoTags: [],
  taxRules: [...STANDARD_TAX_RATE_RULES],
};

const reading: ExpenseEvidenceSelection = {
  id: "doc",
  title: "架空の領収書",
  mime: "image/jpeg",
  byteSize: 1,
  txnDate: "2026-10-02",
  amount: "2500",
  partnerId: null,
  partnerName: "架空書店",
  description: "架空の但し書き",
  registrationNumberPresent: null,
  taxCategoryCode: null,
  readingIssues: [],
  foreignAmount: null,
  suggestedAccountId: "books",
};

const form = (lateEvidence: ExpenseEvidenceSelection | null) => (
  <SimpleEntryForm
    type="expense"
    options={options}
    candidates={{
      recentAccounts: { income: [], expense: [], voucher: [] },
      recentPartnerIds: [],
      partnerPresets: {},
    }}
    today="2026-12-20"
    linkDocument={{ id: "doc", name: "架空の領収書" }}
    guidedPayment={{ kind: "unpaid" }}
    lateEvidence={lateEvidence}
  />
);

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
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

describe("a reading that finishes while the form is open (20-reader §10.5)", () => {
  it("fills the untouched fields and leaves what was typed, even when emptied again", async () => {
    const user = userEvent.setup();
    act(() => root.render(form(null)));
    await user.type(field("金額"), "900");
    await user.type(field("摘要"), "x");
    await user.clear(field("摘要"));

    act(() => root.render(form(reading)));

    expect(field("金額").value).toBe("900");
    expect(field("摘要").value).toBe("");
    expect(field("発生日").value).toBe("2026-10-02");
    expect(field("何に使った").value).toBe("新聞図書費");
    expect(container.textContent).toContain("読み取りの候補");
    expect(container.textContent).toContain("取引先候補: 架空書店");
  });

  it("takes the candidate out of the claim form with its document", async () => {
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
          initial={{ documentId: "doc", documentName: "架空の領収書", suggestedAccountId: "books" }}
        />,
      ),
    );
    expect(field("科目").value).toBe("新聞図書費");
    expect(container.textContent).toContain("読み取りの候補");

    const remove = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "外す",
    )!;
    await userEvent.setup().click(remove);

    expect(field("科目").value).toBe("");
    expect(container.textContent).not.toContain("読み取りの候補");
  });
});
