// @vitest-environment jsdom
// Requires features: invoicing deal-profit
import type { InvoiceFormOptions, InvoiceItemValues } from "@niho-finance/db";
import { STANDARD_TAX_RATE_RULES } from "@niho-finance/ledger";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { InvoiceForm } from "../app/(app)/invoices/_components/invoice-form";
import { RecurringInvoiceForm } from "../app/(app)/invoices/recurring/_components/recurring-invoice-form";
import { OrderEditor } from "../app/customers/orders/editor";
import { blankEditorLine } from "../components/invoice-lines";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => vi.fn() }));
vi.mock("@/components/partners/actions", () => ({ createPickerPartnerAction: vi.fn() }));
vi.mock("../app/(app)/invoices/actions", () => ({}));
vi.mock("../app/(app)/invoices/recurring/actions", () => ({}));
vi.mock("../app/customers/profit/actions", () => ({}));

const item = {
  name: "保守",
  code: "ABC",
  unitPrice: "1100",
  pricesIncludeTax: true,
  unit: "月",
  taxCategoryCode: "sales_10",
  isActive: true,
};
const date = "2027-01-01";
function forms(items?: InvoiceItemValues[]) {
  const options: InvoiceFormOptions = {
    ...(items && { items }),
    partners: [],
    revenueAccounts: [],
    segments: [],
    wallets: [],
    taxCategories: [{ code: "sales_10", name: "10%", isActive: true }],
    taxRules: [...STANDARD_TAX_RATE_RULES],
    fiscalYears: [],
    issuer: null,
    bankAccount: null,
    defaults: { revenueAccountId: null, segmentId: null, taxCategoryCode: "sales_10" },
  };
  const initial = {
    partnerId: "",
    title: "",
    pricesIncludeTax: false,
    note: "",
    revenueAccountId: "",
    segmentId: "",
    lines: [],
  };
  const shared = { options, mode: { kind: "new" as const }, showSegments: false };
  return [
    <InvoiceForm
      {...shared}
      docType="invoice"
      initial={{
        ...initial,
        docType: "invoice",
        issueDate: date,
        dueDate: "",
        recipientContactName: "",
        recipientHonorific: "company",
        issuerContactName: "",
        internalMemo: "",
        paymentMethod: "",
        sourceInvoiceId: "",
      }}
    />,
    <RecurringInvoiceForm
      {...shared}
      today={date}
      senderReady={false}
      approvalRequired={false}
      dueWindowDays={90}
      initial={{
        ...initial,
        name: "",
        automation: "none",
        frequency: "monthly",
        issueDay: "1",
        targetMonthOffset: "0",
        dueMonths: "1",
        dueDay: "31",
        startDate: date,
        endDate: "",
      }}
    />,
    <OrderEditor
      options={{ ...options, items: items ?? [], rounding: "truncate" }}
      dealId="deal"
      customer=""
      deal=""
      title=""
      orderedOn={date}
      dueOn=""
      orderNumber=""
      note=""
      pricesIncludeTax={false}
      initial={[blankEditorLine("line")]}
    />,
  ];
}

it("書類・定期請求・受注で品目を選ぶと数量へ進み、手入力では進まない", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    for (const [i, form] of forms([item]).entries()) {
      act(() => root.render(forms()[i]));
      const original = host.innerHTML;
      act(() => root.render(forms([])[i]));
      expect(host.innerHTML).toBe(original);
      act(() => root.render(form));
      const name = host.querySelector<HTMLInputElement>('input[id$="-name"][list]')!;
      expect(name.list?.options[0]?.label).toContain("ABC");
      const change = (value: string, inputType: string) => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          name,
          value,
        );
        act(() => {
          name.dispatchEvent(new InputEvent("input", { bubbles: true, inputType }));
        });
      };
      const price = () => host.querySelector<HTMLInputElement>('input[id$="-price"]')?.value;
      const leave = () => act(() => name.blur());
      name.focus();
      change("保守", "insertText");
      expect(document.activeElement).toBe(name);
      change("保守点検", "insertText");
      leave();
      expect(price()).toBe("");
      name.focus();
      change("ABC", "insertText");
      leave();
      expect([name.value, price()]).toEqual(["保守", "1000"]);
      name.focus();
      change("", "deleteContentBackward");
      change("保守", i === 0 ? "insertReplacementText" : "");
      expect(document.activeElement?.id).toMatch(/-quantity$/);
    }
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
