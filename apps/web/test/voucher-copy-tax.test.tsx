// @vitest-environment jsdom
/** コピーして記録: the split of a tax-exclusive entry on another date (02 §3). */
import { STANDARD_TAX_RATE_RULES, TAX_CATEGORIES, type CalendarDate } from "@niho-finance/ledger";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  blankLine,
  VoucherForm,
  type OriginalRow,
} from "../app/(app)/entries/_components/voucher-form";

const { preview } = vi.hoisted(() => ({ preview: vi.fn() }));
vi.mock("../app/(app)/entries/actions", () => ({ previewVoucherCopyTaxAction: preview }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => vi.fn() }));

const CHECK_SPLIT = "仮払消費税と費用の内訳を確認してください";
const march: CalendarDate = "2027-03-31";
const row = (
  side: OriginalRow["side"],
  accountId: string,
  amount: string,
  taxCategoryCode = "na",
  taxAmount = "0",
): OriginalRow => ({ side, accountId, subAccountId: "", amount, taxCategoryCode, taxAmount });
/** 税込 108 円 and 54 円 of food: 54 円 at 1% has no 仮払消費税. */
const entries = {
  108: {
    march: [
      row("debit", "food", "100", "purchase_8r", "8"),
      row("debit", "input-tax", "8"),
      row("credit", "bank", "108"),
    ],
    april: [
      row("debit", "food", "107", "purchase_1r", "1"),
      row("debit", "input-tax", "1"),
      row("credit", "bank", "108"),
    ],
  },
  54: {
    march: [
      row("debit", "food", "50", "purchase_8r", "4"),
      row("debit", "input-tax", "4"),
      row("credit", "bank", "54"),
    ],
    april: [row("debit", "food", "54", "purchase_1r", "0"), row("credit", "bank", "54")],
  },
};

const account = (id: string, code: string, name: string, kind: "asset" | "expense") => ({
  id,
  code,
  name,
  kind,
  category: kind === "asset" ? "current_asset" : "sga",
  defaultTaxCategoryCode: null,
  defaultSegmentId: null,
  isActive: true,
});
const options = {
  fiscalYears: [
    { id: "a", no: 1, startDate: "2026-04-01", endDate: "2027-03-31" },
    { id: "b", no: 2, startDate: "2027-04-01", endDate: "2028-03-31" },
  ].map((year) => ({
    ...year,
    lockedThrough: null,
    status: "open",
    consumptionTax: "general",
    accountingMethod: "tax_exclusive",
  })),
  accounts: [
    account("food", "5330", "架空の会議費", "expense"),
    account("input-tax", "1410", "仮払消費税", "asset"),
    account("bank", "1100", "架空の預金", "asset"),
  ],
  subAccounts: [{ id: "sub", accountId: "food", code: "1", name: "架空の区分", isActive: true }],
  taxCategories: TAX_CATEGORIES.map((category) => ({ ...category, isActive: true })),
  taxRules: STANDARD_TAX_RATE_RULES,
  segments: [],
  partners: [],
  wallets: [],
  memoTags: [],
  entryTemplates: [],
} as unknown as Parameters<typeof VoucherForm>[0]["options"];

let host: HTMLDivElement;
let root: Root;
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

function open(gross: keyof typeof entries) {
  const rows = entries[gross];
  preview.mockImplementation((_id: string, date: string) =>
    Promise.resolve({
      ok: true,
      data: {
        review: false,
        original: {
          accountingMethod: "tax_exclusive",
          rows: date < "2027-04-01" ? rows.march : rows.april,
        },
      },
    }),
  );
  act(() =>
    root.render(
      <VoucherForm
        options={options}
        today={march}
        kinds={["normal"]}
        initial={{
          kind: "normal",
          entryDate: march,
          description: "架空の飲み物",
          partnerId: "",
          memoTagIds: [],
          lines: rows.march.map((item, index) => ({
            ...blankLine(`line-${index + 1}`, item.side),
            edited: { taxCategoryCode: true, segmentId: true },
            accountId: item.accountId,
            amount: item.amount,
            taxCategoryCode: item.taxCategoryCode,
          })),
        }}
        mode={{
          kind: "new",
          copy: {
            entryId: "source",
            previewDate: march,
            review: false,
            original: { accountingMethod: "tax_exclusive", rows: rows.march },
          },
        }}
      />,
    ),
  );
}
const fields = (name: string) => [
  ...host.querySelectorAll<HTMLInputElement | HTMLSelectElement>(`[id$="-${name}"]`),
];
const amounts = () => fields("amount").map((field) => field.value);
const taxes = () => fields("tax").map((field) => field.value);
const input = (field: HTMLInputElement, value: string) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
};
const move = (date: string) =>
  act(async () => {
    input(host.querySelector<HTMLInputElement>("input[id$='-date']")!, date);
    await Promise.resolve();
  });

it("moves the net amount and 仮払消費税 together, whatever sub-account was chosen", async () => {
  open(108);
  const sub = () => host.querySelector<HTMLSelectElement>("select[id$='-sub']")!;
  await userEvent.setup().selectOptions(sub(), "sub");
  await move("2027-04-01");
  expect(amounts()).toEqual(["107", "1", "108"]);
  expect(taxes()[0]).toBe("purchase_1r");
  expect(sub().value).toBe("sub");
  expect(host.textContent).not.toContain(CHECK_SPLIT);
});

it("drops and restores 仮払消費税 where 1% has none", async () => {
  open(54);
  await move("2027-04-01");
  expect(amounts()).toEqual(["54", "54"]);
  expect(taxes()[0]).toBe("purchase_1r");
  await move("2027-03-30");
  expect(amounts()).toEqual(["50", "4", "54"]);
  expect(taxes()[0]).toBe("purchase_8r");
  expect(host.textContent).not.toContain(CHECK_SPLIT);
});

it("keeps a split changed by hand and asks to check it while the rate differs", async () => {
  open(108);
  act(() => input(fields("amount")[0] as HTMLInputElement, "200"));
  await move("2027-04-01");
  expect(amounts()).toEqual(["200", "8", "108"]);
  expect(taxes()[0]).toBe("purchase_8r");
  expect(host.textContent).toContain(CHECK_SPLIT);
  await move("2027-03-30");
  expect(host.textContent).not.toContain(CHECK_SPLIT);
  // Back as it was copied: the split follows the date again.
  act(() => input(fields("amount")[0] as HTMLInputElement, "100"));
  await move("2027-04-01");
  expect(amounts()).toEqual(["107", "1", "108"]);
});

it("keeps a tax category chosen by hand, even the one that was copied", async () => {
  open(108);
  const user = userEvent.setup();
  const tax = () => fields("tax")[0] as HTMLSelectElement;
  await user.selectOptions(tax(), "purchase_10");
  await user.selectOptions(tax(), "purchase_8r");
  await move("2027-04-01");
  expect(amounts()).toEqual(["100", "8", "108"]);
  expect(tax().value).toBe("purchase_8r");
  expect(host.textContent).toContain(CHECK_SPLIT);
});

it("コピーの科目を替えても税区分を保ち、既定を選べる", async () => {
  const user = userEvent.setup();
  open(108);
  expect(host.textContent).not.toContain("科目の既定:");
  await user.selectOptions(fields("account")[0]!, "bank");
  expect(taxes()[0]).toBe("purchase_8r");
  expect(host.textContent).toContain("科目の既定: 対象外");
  await user.click(
    [...host.querySelectorAll("button")].find((button) => button.textContent === "既定にする")!,
  );
  expect(taxes()[0]).toBe("na");
  expect(host.textContent).not.toContain("科目の既定:");
});
