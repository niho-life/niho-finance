// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { InvoiceDocument } from "../app/(app)/invoices/_components/invoice-document";
import {
  initialPaymentMethods,
  PaymentMethods,
  requiredPaymentMethod,
} from "../app/(app)/invoices/_components/payment-methods";
import { DeliveryFields } from "@/components/documents/delivery-fields";
import type { InvoicePdfData } from "@/lib/pdf/invoice";
import { CARD_URL_PREVIEW } from "@niho-finance/ledger";

import { InvoicePageControls } from "../app/(app)/invoices/_components/invoice-page-controls";
import { InvoicePageForm } from "../app/(app)/invoices/settings/invoice-page-form";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("../app/(app)/invoices/actions", () => ({
  manageInvoicePageAction: vi.fn(),
  saveInvoicePageAction: vi.fn(),
}));

afterEach(() => vi.unstubAllGlobals());

it("limits the receiving page controls to the current state and role", () => {
  const buttons = (created: boolean, stopped: boolean) => {
    const host = document.createElement("div");
    host.innerHTML = renderToStaticMarkup(
      <InvoicePageControls id="invoice" page={{ created, stopped }} />,
    );
    return [...host.querySelectorAll("button")].map((button) => button.textContent);
  };
  expect(buttons(false, false)).toEqual(["受取ページの URL をコピー"]);
  expect(buttons(true, false)).toEqual([
    "受取ページの URL をコピー",
    "受取ページの URL を作り直す",
    "受取ページを止める",
  ]);
  expect(buttons(true, true)).toEqual(["受取ページの URL を作り直す"]);
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(<InvoicePageForm enabled={false} canEdit={false} />);
  expect(host.querySelector<HTMLButtonElement>('[role="switch"]')?.disabled).toBe(true);
  expect(host.querySelectorAll("button")).toHaveLength(1);
});

it("keeps existing choices and uses the old method only for a legacy draft", () => {
  const options = { paymentMethods: ["card" as const], cardPaymentAvailable: true };
  expect(initialPaymentMethods({}, options, false)).toEqual(["card"]);
  expect(
    initialPaymentMethods({ paymentMethods: [], paymentMethod: "direct_debit" }, options, true),
  ).toEqual(["direct_debit"]);
  expect(
    initialPaymentMethods({ paymentMethods: [], paymentMethod: "card" }, options, true),
  ).toEqual(["bank_transfer"]);
  expect(
    initialPaymentMethods({ paymentMethods: ["bank_transfer", "direct_debit"] }, options, true),
  ).toEqual(["bank_transfer", "direct_debit"]);
  expect(initialPaymentMethods({}, { ...options, cardPaymentAvailable: false }, false)).toEqual([
    "bank_transfer",
  ]);
});

it("changes the ordered form values by name and keyboard, and reports an empty selection", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const user = userEvent.setup();
  function Form() {
    const [value, setValue] = useState(initialPaymentMethods({}, {}, false));
    return <PaymentMethods value={value} onChange={setValue} cardAvailable />;
  }
  try {
    act(() => root.render(<Form />));
    const switches = [...host.querySelectorAll<HTMLButtonElement>('[role="switch"]')];
    expect(switches.map((button) => button.getAttribute("aria-label"))).toEqual([
      "口座振込",
      "カード決済",
      "口座振替",
    ]);
    await act(async () => user.click(host.querySelector("label")!));
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(requiredPaymentMethod);
    switches[1]!.focus();
    await act(async () => user.keyboard(" "));
    expect(switches[1]!.getAttribute("aria-checked")).toBe("true");
    expect(host.querySelector('[role="alert"]')).toBeNull();
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("hides the unavailable switch and keeps the old selector for quotes and orders", () => {
  const html = renderToStaticMarkup(
    <PaymentMethods cardAvailable={false} value={["bank_transfer"]} onChange={() => {}} />,
  );
  expect(html).not.toContain("カード決済");
  for (const type of ["invoice", "quote", "purchase_order"] as const) {
    const fields = renderToStaticMarkup(
      <DeliveryFields type={type} values={{ issueDate: "2027-01-01" }} />,
    );
    expect(fields.includes("お支払方法（書類に記載）")).toBe(type !== "invoice");
  }
});

it("shows only the selected instructions and preserves the old invoice layout", () => {
  const detail: InvoicePdfData = {
    docType: "invoice",
    status: "draft",
    number: "draft",
    title: null,
    issueDate: "2027-01-01",
    dueDate: null,
    pricesIncludeTax: false,
    note: null,
    paymentMethod: "direct_debit",
    issuer: {
      name: "架空商会",
      address: null,
      buildingName: null,
      representative: null,
      contactName: null,
      invoiceRegistrationNumber: null,
      invoiceRegisteredOn: null,
      qualified: false,
      bankAccount: {
        bankName: "架空銀行",
        branchName: "見本支店",
        accountType: "ordinary",
        accountNumber: "0000000",
        accountHolder: "架空商会",
        note: null,
      },
    },
    recipient: {
      name: "架空事業所",
      address: null,
      contactName: null,
      partnerId: "p",
      honorific: "company",
      email: null,
      partnerIsActive: true,
    },
    qualified: false,
    lines: [],
    rates: [],
    hasReducedRate: false,
    total: 100n,
    voidReason: null,
  };
  const draw = (paymentMethods?: string[]) =>
    renderToStaticMarkup(<InvoiceDocument detail={{ ...detail, paymentMethods }} />);
  expect(draw([])).toEqual(draw());
  expect(draw([])).toContain("架空銀行");
  expect(draw([])).toContain("口座振替");
  expect(draw(["card"])).toContain(CARD_URL_PREVIEW);
  expect(draw(["card"])).not.toContain("架空銀行");
  expect(draw(["direct_debit"])).not.toContain("架空銀行");
  expect(draw(["bank_transfer"])).not.toContain("口座振替");
  const all = draw(["card", "direct_debit", "bank_transfer"]);
  expect(all.indexOf("お振込先")).toBeLessThan(all.indexOf("カードでのお支払い"));
  expect(all.indexOf("カードでのお支払い")).toBeLessThan(all.indexOf("口座振替"));
});

it("lets a draft turn card payment off after it stops being available", () => {
  const html = renderToStaticMarkup(
    <PaymentMethods cardAvailable={false} value={["bank_transfer", "card"]} onChange={() => {}} />,
  );
  const card = html.match(/<button[^>]*aria-label="カード決済"[^>]*>/)?.[0];
  expect(card).toContain('aria-checked="true"');
  expect(card).not.toContain("disabled=");
});
