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

const spies = vi.hoisted(() => ({ loadEvidence: vi.fn() }));
vi.mock("../app/(app)/expenses/actions", () => ({
  loadExpenseEvidenceAction: spies.loadEvidence,
  submitExpenseClaimAction: vi.fn(),
}));
vi.mock("../app/(app)/entries/actions", () => ({ postSimpleEntryAction: vi.fn() }));
vi.mock("../app/(app)/expenses/waiting/actions", () => ({}));
vi.mock("../app/(app)/documents/_components/uploader", () => ({ Uploader: () => null }));
vi.mock("@/components/wallets/default-wallets-button", () => ({
  DefaultWalletsButton: () => null,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => vi.fn() }));

const today = "2026-12-20";
const purchase = (code: string, name: string) => ({
  code,
  name,
  kind: "taxable" as const,
  direction: "purchase" as const,
  isActive: true,
});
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
  accounts: [],
  subAccounts: [],
  taxCategories: [
    purchase("purchase_10", "課税仕入 10%"),
    purchase("purchase_exempt", "非課税仕入"),
    purchase("purchase_out", "不課税仕入"),
    purchase("purchase_10_ni", "課税仕入 10%（インボイスなし）"),
    purchase("purchase_8r", "課税仕入 8%（軽減）"),
    purchase("purchase_8r_ni", "課税仕入 8%（軽減・インボイスなし）"),
  ],
  showSegments: true,
  segments: [],
  partners: [],
  memoTags: [],
  taxRules: [...STANDARD_TAX_RATE_RULES],
};

const evidence = (
  id: string,
  registrationNumberPresent: boolean,
  taxCategoryCode: string,
): ExpenseEvidenceSelection => ({
  id,
  title: id,
  mime: "application/pdf",
  byteSize: 1,
  txnDate: today,
  amount: "11000",
  partnerId: null,
  partnerName: null,
  description: null,
  registrationNumberPresent,
  taxCategoryCode,
  readingIssues: [],
  foreignAmount: null,
});
const documents = {
  overseas: evidence("overseas", false, "purchase_out"),
  domestic: evidence("domestic", true, "purchase_10"),
};
const choices = Object.values(documents).map(({ id }) => ({
  id,
  title: id,
  kind: "領収書",
  date: null,
  amount: null,
  partner: null,
}));

const candidates = {
  recentAccounts: { income: [], expense: [], voucher: [] },
  recentPartnerIds: [],
  partnerPresets: {},
};

const forms = {
  支出: (
    <SimpleEntryForm
      type="expense"
      options={options}
      candidates={candidates}
      today={today}
      guidedPayment={{ kind: "unpaid" }}
      evidenceChoices={choices as never}
    />
  ),
  立替精算: (
    <ExpenseClaimForm
      claimants={[{ id: "me", label: "架空 太郎" }]}
      defaultClaimantId="me"
      options={options}
      accounts={[]}
      inbox={choices}
      ownerWalletId={null}
      today={today}
    />
  ),
};

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  spies.loadEvidence.mockImplementation((id: keyof typeof documents) =>
    Promise.resolve({ ok: true, data: documents[id] }),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

/** The select that offers this value. */
function selectWith(value: string) {
  const found = [...host.querySelectorAll("select")].find((select) =>
    [...select.options].some((option) => option.value === value),
  );
  if (!found) throw new Error(`no select offers ${value}`);
  return found;
}
const tax = () => selectWith("purchase_out").value;
async function choose(value: string, among = value) {
  await act(() => userEvent.selectOptions(selectWith(among), value));
}

describe.each(Object.entries(forms))("%s: 税区分 when the evidence changes", (_name, form) => {
  beforeEach(() => act(() => root.render(form)));

  it("follows the next document after an overseas one without a number", async () => {
    await choose("overseas");
    expect(tax()).toBe("purchase_out");
    await choose("domestic");
    expect(tax()).toBe("purchase_10");
  });

  it("returns to the default when the document is removed", async () => {
    await choose("overseas");
    expect(tax()).toBe("purchase_out");
    await choose("", "overseas");
    expect(tax()).toBe("purchase_10");
  });

  it.each(["purchase_10", "purchase_8r"])(
    "books %s chosen by hand without an invoice only while the document has no number",
    async (code) => {
      // Choosing another category first makes the choice of the default itself an edit.
      await choose("purchase_exempt");
      await choose(code);
      const seen = [tax()];
      await choose("overseas");
      seen.push(tax());
      await choose("domestic");
      seen.push(tax());
      await choose("overseas");
      await choose("", "overseas");
      seen.push(tax());
      expect(seen).toEqual([code, `${code}_ni`, code, code]);
    },
  );

  it("keeps the category chosen by hand", async () => {
    await choose("purchase_exempt");
    await choose("overseas");
    expect(tax()).toBe("purchase_exempt");
    await choose("domestic");
    expect(tax()).toBe("purchase_exempt");
    await choose("", "domestic");
    expect(tax()).toBe("purchase_exempt");
  });
});
