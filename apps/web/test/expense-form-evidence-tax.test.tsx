// @vitest-environment jsdom
import type { EntryFormOptions } from "@niho-finance/db";
import {
  buildDetailedSimpleEntry,
  STANDARD_TAX_RATE_RULES,
  type DetailedSimpleEntryInput,
} from "@niho-finance/ledger";
import userEvent from "@testing-library/user-event";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExpenseEvidenceSelection } from "../app/(app)/expenses/actions";
import { SimpleEntryForm } from "../app/(app)/entries/_components/simple-entry-form";
import { ExpenseClaimForm } from "../app/(app)/expenses/_components/expense-claim-form";

const spies = vi.hoisted(() => ({ loadEvidence: vi.fn(), post: vi.fn(), submit: vi.fn() }));
vi.mock("../app/(app)/expenses/actions", () => ({
  loadExpenseEvidenceAction: spies.loadEvidence,
  submitExpenseClaimAction: spies.submit,
}));
vi.mock("../app/(app)/entries/actions", () => ({ postSimpleEntryAction: spies.post }));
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
  for (const spy of [spies.post, spies.submit])
    spy.mockReset().mockResolvedValue({ ok: false, message: "", fieldErrors: {} });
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

const account = (id: string, code: string, kind: "expense" | "asset" | "liability") => ({
  id,
  code,
  name: id,
  kind,
  group: (kind === "expense" ? "sga" : `current_${kind}`) as never,
  defaultTaxCategoryCode: kind === "expense" ? "purchase_10" : "na",
  defaultSegmentId: null,
  isCashLike: false,
  isActive: true,
});
const booked = (consumptionTax: "general" | "exempt"): EntryFormOptions => ({
  ...options,
  fiscalYears: options.fiscalYears.map((year) => ({
    ...year,
    consumptionTax,
    accountingMethod: consumptionTax === "exempt" ? "tax_inclusive" : "tax_exclusive",
  })),
  accounts: [
    account("消耗品費", "5200", "expense"),
    account("通信費", "5300", "expense"),
    account("仮払消費税", "1400", "asset"),
    account("未払金", "2100", "liability"),
  ],
  segments: [{ id: "corporate", code: "corporate", name: "共通", isActive: true }],
});
const expense = (consumptionTax: "general" | "exempt") => (
  <SimpleEntryForm
    type="expense"
    options={booked(consumptionTax)}
    candidates={candidates}
    today={today}
    guidedPayment={{ kind: "unpaid" }}
    evidenceChoices={choices as never}
    initial={{ accountId: "消耗品費", amount: "11,000", segmentId: "corporate" }}
  />
);
const claim = (consumptionTax: "general" | "exempt") => (
  <ExpenseClaimForm
    claimants={[{ id: "me", label: "架空 太郎" }]}
    defaultClaimantId="me"
    options={booked(consumptionTax)}
    accounts={booked(consumptionTax).accounts.slice(0, 2)}
    inbox={choices}
    ownerWalletId={null}
    today={today}
    initial={{ accountId: "消耗品費", amount: "11,000", segmentId: "corporate" }}
  />
);

/** What a form sends to its action, as far as these tests read it. */
interface Sent {
  amount: string;
  taxCategoryCode: string;
  detailLines: { amount: string; taxCategoryCode: string }[];
}
const sentBy = (spy: typeof spies.post) => spy.mock.calls[0]?.[0] as Sent;

async function register() {
  await act(() =>
    host
      .querySelector("form")
      ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
}
async function addRow(label: "内訳" | "控除", amount: string) {
  const button = [...host.querySelectorAll("button")].find(
    (item) => item.textContent === `${label}を追加`,
  );
  await act(() => userEvent.click(button as HTMLElement));
  const row = [...host.querySelectorAll("fieldset")].at(-1) as HTMLElement;
  await act(() => userEvent.selectOptions(row.querySelector("select") as HTMLElement, "通信費"));
  await act(() => userEvent.type(row.querySelector("input") as HTMLElement, amount));
}
const rowTax = (row: number) =>
  [...(host.querySelectorAll("fieldset")[row]?.querySelectorAll("select") ?? [])].find((select) =>
    [...select.options].some((option) => option.value === "purchase_out"),
  ) as HTMLSelectElement;

describe("支出: 税区分 of the 内訳 rows", () => {
  beforeEach(() => act(() => root.render(expense("general"))));

  it.each(["purchase_10", "purchase_8r"])(
    "books a row's %s without an invoice only while the document has no number",
    async (code) => {
      await addRow("内訳", "2200");
      await act(() => userEvent.selectOptions(rowTax(0), code));
      const seen = [rowTax(0).value];
      for (const [value, among] of [
        ["overseas", "overseas"],
        ["domestic", "domestic"],
        ["overseas", "overseas"],
        ["", "overseas"],
      ] as const) {
        await choose(value, among);
        seen.push(rowTax(0).value);
      }
      expect(seen).toEqual([code, `${code}_ni`, code, `${code}_ni`, code]);
    },
  );

  it("keeps the account's own category when the account changes under such a document", async () => {
    await choose("overseas");
    await addRow("内訳", "2200");
    expect(rowTax(0).value).toBe("purchase_10_ni");
    await choose("domestic");
    expect(rowTax(0).value).toBe("purchase_10");
  });

  it("registers the amounts of the preview, and leaves a 控除 row as chosen", async () => {
    await addRow("内訳", "2200");
    await addRow("控除", "1100");
    await choose("overseas");
    await choose("purchase_10");
    expect([rowTax(0).value, rowTax(1).value]).toEqual(["purchase_10_ni", "purchase_10"]);

    const shown = [...host.querySelectorAll('[aria-label="仕訳プレビュー"] li')].map((line) =>
      [...line.children].map((cell) => cell.textContent),
    );
    await register();
    const sent = sentBy(spies.post);
    expect([sent, ...sent.detailLines].map((line) => line.taxCategoryCode)).toEqual([
      "purchase_10_ni",
      "purchase_10_ni",
      "purchase_10",
    ]);

    const yen = (value: string) => BigInt(value.replaceAll(",", ""));
    const { accounts, segments, taxRules } = booked("general");
    const journal = buildDetailedSimpleEntry(
      {
        ...sent,
        amount: yen(sent.amount),
        counterpart: null,
        detailLines: sent.detailLines.map((line) => ({
          ...line,
          amount: yen(line.amount),
        })),
      } as unknown as DetailedSimpleEntryInput,
      {
        accountingMethod: "tax_exclusive",
        accounts: new Map(accounts.map((item) => [item.id, item])),
        wallets: new Map(),
        corporateSegmentId: segments[0]?.id ?? null,
        taxRules,
      },
    );
    // 70% of the tax in 11,000 and 2,200 yen is creditable from 2026-10; the 控除 row reverses all of its own.
    expect(
      journal.lines.filter((line) => line.accountId === "仮払消費税").map((line) => line.amount),
    ).toEqual([700n, 140n, 100n]);
    expect(shown).toEqual(
      journal.lines.map((line) => [
        line.side === "debit" ? "借方" : "貸方",
        line.accountId,
        `${line.amount.toLocaleString("en-US")} 円`,
      ]),
    );
  });
});

describe("an exempt year", () => {
  it("支出 registers the accounts' own categories whatever the document says", async () => {
    act(() => root.render(expense("exempt")));
    await addRow("内訳", "2200");
    await choose("overseas");
    await register();
    const sent = sentBy(spies.post);
    expect([sent.taxCategoryCode, sent.detailLines[0]?.taxCategoryCode]).toEqual([
      "purchase_10",
      "purchase_10",
    ]);
  });

  it("立替精算 registers the account's own category whatever the document says", async () => {
    act(() => root.render(claim("exempt")));
    await choose("overseas");
    await register();
    expect(sentBy(spies.submit).taxCategoryCode).toBe("purchase_10");
  });
});
