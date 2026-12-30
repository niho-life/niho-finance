// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { CancelPayablePaymentButton } from "@/app/(app)/payables/_components/payment-controls";
import { PayableForm, type PayableFormModel } from "@/app/(app)/payables/_components/payable-form";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => vi.fn() }));
vi.mock("@/app/(app)/payables/actions", () => ({
  registerPayableAction: vi.fn(),
  savePaymentTermsAction: vi.fn(),
}));

it("shows every payment and the net withdrawal total in the cancellation dialog", () => {
  const payments = [
    { no: 1, partner: "架空商店", amount: "11000" },
    { no: 2, partner: "架空工房", amount: "9979" },
  ];
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    act(() =>
      root.render(
        <CancelPayablePaymentButton
          documentId="doc"
          entryId="entry"
          entryNoValue={1}
          fromStatement
          remainingAfter="11,000"
          withdrawalPayments={payments}
        />,
      ),
    );
    act(() => host.querySelector("button")!.click());
    const dialog = host.querySelector("dialog")!;
    expect(dialog.open).toBe(true);
    expect(dialog.querySelector("button:last-child")?.textContent).toBe("2 件の支払を取り消す");
    expect(host.textContent).toContain("2 件 · 20,979 円");
    expect(host.textContent).toContain("架空商店 · No. 1");
    expect(host.textContent).toContain("架空工房 · No. 2");
  } finally {
    act(() => root.unmount());
    Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
    Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
    vi.unstubAllGlobals();
  }
});

it("edits a split, fills the remaining amount and returns to one line", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const model: PayableFormModel = {
    documentId: "doc",
    documentRegistrationNumber: null,
    feeSpecialDueHeadcount: 0,
    feeSpecialDueApproved: false,
    rates: [],
    partners: [],
    accounts: [],
    taxCategories: [],
    segments: [],
    wallets: [],
    fiscalYears: [],
    taxRules: [],
    defaults: { accountId: null, segmentId: null },
    initial: {
      partnerId: "",
      invoiceDate: "",
      evidenceDueDate: null,
      amount: "2300",
      walletId: "",
    },
  };
  const button = (text: string) =>
    [...host.querySelectorAll("button")].find((item) => item.textContent === text)!;
  const click = (text: string) => act(() => button(text).click());
  try {
    act(() => root.render(<PayableForm model={model} />));
    click("行を分ける");
    const rows = () => [
      ...host.querySelectorAll<HTMLInputElement>("fieldset input[inputmode=numeric]"),
    ];
    expect(rows()[0]?.value).toBe("2300");
    act(() => {
      const input = rows()[0]!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input,
        "1100",
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(rows()[1]?.value).toBe("1,200");
    expect(host.textContent).toContain("残り 0 円");
    expect(button("支払予定を登録").disabled).toBe(false);
    click("行を追加");
    expect(button("支払予定を登録").disabled).toBe(true);
    click("削除");
    click("削除");
    expect(button("行を分ける")).toBeDefined();
    expect(rows()).toHaveLength(0);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
