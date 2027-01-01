// @vitest-environment jsdom
/** 受領を記録: the default 税区分 reads the date, the account and the invoice (02 §3). */
import { act } from "react";
import { createRoot } from "react-dom/client";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import {
  ReceiptDateField,
  ReceiptInvoiceField,
  ReceiptScope,
  ReceiptTaxField,
} from "@/app/(app)/payables/contracts/form";

vi.mock("@/app/(app)/payables/contracts/actions", () => ({ writeContract: vi.fn() }));

const taxes = [
  { id: "purchase_10", label: "10%" },
  { id: "purchase_8r", label: "8%（軽減）" },
  { id: "purchase_1r", label: "1%（飲食料品）" },
];
const invoices = [
  { id: "plain", label: "架空の請求書", evidenceRate: null },
  { id: "eight", label: "8% の架空の請求書", evidenceRate: 8 },
];

it.each([
  ["an 8% default", "purchase_8r", null, "purchase_1r", "purchase_8r"],
  ["a 1% default", "purchase_1r", null, "purchase_1r", "purchase_8r"],
  ["a newspaper", "purchase_8r", "5420", "purchase_8r", "purchase_8r"],
])("reads %s on the receipt", async (_name, defaultCode, accountCode, plain, eight) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const user = userEvent.setup();
  try {
    act(() =>
      root.render(
        <ReceiptScope today="2027-04-01">
          <ReceiptDateField max="2027-04-01" />
          <ReceiptInvoiceField invoices={invoices} />
          <ReceiptTaxField defaultCode={defaultCode} accountCode={accountCode} taxes={taxes} />
        </ReceiptScope>,
      ),
    );
    const field = (name: string) =>
      host.querySelector<HTMLSelectElement>(`select[name="${name}"]`)!;
    expect(field("taxCategoryCode").value).toBe(plain);
    await user.selectOptions(field("documentId"), "eight");
    expect(field("taxCategoryCode").value).toBe(eight);
    await user.selectOptions(field("documentId"), "plain");
    expect(field("taxCategoryCode").value).toBe(plain);
    // What was picked by hand stays.
    await user.selectOptions(field("taxCategoryCode"), "purchase_10");
    await user.selectOptions(field("documentId"), "eight");
    expect(field("taxCategoryCode").value).toBe("purchase_10");
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
