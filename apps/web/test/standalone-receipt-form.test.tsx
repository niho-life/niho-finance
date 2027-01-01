// @vitest-environment jsdom
import type { InvoiceFormOptions } from "@niho-finance/db";
import { STANDARD_TAX_RATE_RULES } from "@niho-finance/ledger";
import userEvent from "@testing-library/user-event";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { StandaloneReceiptForm } from "../app/(app)/sales/receipts/new/standalone-form";

const spies = vi.hoisted(() => ({ issue: vi.fn(), replace: vi.fn(), toast: vi.fn() }));
vi.mock("../app/(app)/invoices/actions", () => ({ issueStandaloneReceiptAction: spies.issue }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: spies.replace }) }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => spies.toast }));

const options: InvoiceFormOptions = {
  partners: [],
  revenueAccounts: [],
  segments: [],
  wallets: [],
  taxCategories: [
    { code: "sales_10", name: "課税売上 10%", isActive: true },
    { code: "sales_1r", name: "課税売上 1%（飲食料品）", isActive: true },
  ],
  taxRules: [...STANDARD_TAX_RATE_RULES],
  fiscalYears: [],
  issuer: {
    name: "架空商会",
    address: null,
    buildingName: null,
    representative: null,
    invoiceRegistrationNumber: null,
    invoiceRegisteredOn: null,
  },
  bankAccount: null,
  defaults: { revenueAccountId: null, segmentId: null, taxCategoryCode: "sales_10" },
};

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = true;
      },
    },
    close: {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = false;
      },
    },
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root.render(
      <StandaloneReceiptForm
        requestId="01K00000000000000000000000"
        list=""
        today="2026-12-18"
        options={options}
        note=""
      />,
    ),
  );
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("defaults to standalone issue and submits without invoice, source entry or bookkeeping fields", async () => {
  const user = userEvent.setup();
  expect(host.querySelector<HTMLInputElement>("#recordSale")?.checked).toBe(false);
  expect(host.querySelector("#walletId")).toBeNull();
  expect(host.querySelector("#accountId")).toBeNull();
  await act(async () => {
    await user.type(host.querySelector<HTMLInputElement>("#recipientName")!, "架空顧客");
    await user.type(host.querySelector<HTMLInputElement>("#amount-0")!, "1100");
    await user.click(host.querySelector<HTMLButtonElement>('button[type="submit"]')!);
  });
  expect(host.querySelector("dialog")?.open).toBe(true);
  expect(host.querySelector("dialog")?.textContent).toContain("領収書のみ発行します");
  expect(spies.issue).not.toHaveBeenCalled();
  spies.issue.mockResolvedValue({
    ok: true,
    data: { id: "receipt", number: "RC-2026-0001", pdfDocumentId: "pdf" },
  });
  const button = [...host.querySelectorAll("dialog button")].find(
    (item) => item.textContent === "発行する",
  )!;
  await act(async () => {
    await user.click(button);
  });
  expect(spies.issue).toHaveBeenCalledWith(
    expect.objectContaining({
      recipientName: "架空顧客",
      amounts: [{ amount: "1100", taxCategoryCode: "sales_10" }],
      recordSale: false,
    }),
  );
  expect(spies.issue.mock.calls[0]![0]).not.toHaveProperty("walletId");
  expect(spies.replace).toHaveBeenCalledWith("/sales/receipts/receipt");
});

it("offers 1% from 2027-04-01 and keeps it once chosen", async () => {
  const user = userEvent.setup();
  const tax = host.querySelector<HTMLSelectElement>("#tax-0")!;
  const codes = () => [...tax.options].map(({ value }) => value);
  const date = (value: string) => {
    const input = host.querySelector<HTMLInputElement>("#transactionDate")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  expect(codes()).toEqual(["sales_10"]);
  date("2027-04-01");
  expect(codes()).toEqual(["sales_10", "sales_1r"]);
  await act(() => user.selectOptions(tax, "sales_1r"));
  date("2027-03-31");
  expect(tax.value).toBe("sales_1r");
  await act(() => user.selectOptions(tax, "sales_10"));
  expect(codes()).toEqual(["sales_10"]);
});
