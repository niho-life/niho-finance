import { suggestedDueDate } from "@/app/(app)/invoices/_lib/suggested-due-date";
import { lineAmountErrors } from "@/app/(app)/invoices/_lib/line-totals";
import { shouldRemind } from "@/app/(app)/invoices/_lib/mail-draft";
import { transferReturn } from "@/lib/transfer-return";
import { PartnerPicker } from "@/components/partners/partner-picker";
import { expect, it, vi } from "vitest";
import { suggestedFee } from "@/app/(app)/invoices/_components/payment-controls";
import { NoticeFields, NewContractForm } from "@/app/(app)/payables/contracts/form";
import { renderToStaticMarkup } from "react-dom/server";
vi.mock("@/app/(app)/invoices/actions", () => ({}));
vi.mock("@/app/(app)/payables/contracts/actions", () => ({}));
vi.mock("@/app/(app)/documents/_components/uploader", () => ({ Uploader: () => null }));
vi.mock("@/components/partners/actions", () => ({}));
it("offers a fee for a shortfall of 1 to 1100 yen", () => {
  expect([0n, 1n, 1100n, 1101n].map((gap) => suggestedFee(5000n, 5000n - gap))).toEqual([
    false,
    true,
    true,
    false,
  ]);
});
it("offers the order with its sent date in the notice form", () => {
  const html = renderToStaticMarkup(
    <NoticeFields
      today="2026-12-31"
      documents={[
        { id: "order", label: "発注書 1 · 送付 2026/12/01", date: "2026-12-01", email: true },
      ]}
    />,
  );
  expect(html).toContain("発注書 1 · 送付 2026/12/01");
});

it("lets the first contract start without evidence", () => {
  const html = renderToStaticMarkup(
    <NewContractForm today="2026-12-01" documents={[]} partners={[]} />,
  );
  expect(html).toContain("この画面で預ける");
  expect(html).toContain("あとで登録する");
  expect(html).toContain("契約を登録");
});

it("keeps the fee kind of the contract being renewed", () => {
  const partner = {
    id: "one",
    label: "架空の制作室",
    isIndividual: true,
    withholdingKind: "creative",
    closingDay: 31,
    dueMonths: 1,
    dueDay: 31,
  };
  const chosen = (renewal?: Parameters<typeof NewContractForm>[0]["renewal"]) => {
    const html = renderToStaticMarkup(
      <NewContractForm
        today="2026-12-01"
        documents={[]}
        partners={[partner]}
        {...(renewal && { renewal })}
      />,
    );
    return /name="feeKind".*?<option value="(\w+)" selected/.exec(html)?.[1];
  };
  const renewal = { id: "old", partnerId: "one", beginsOn: "2027-01-01" };
  expect(chosen({ ...renewal, terms: { feeKind: "none" } })).toBe("none");
  expect(chosen({ ...renewal, terms: { feeKind: "professional" } })).toBe("professional");
  expect(chosen({ ...renewal, terms: {} })).toBe("unknown");
});

it("returns only to the filtered transfer list", () => {
  const href = "/expenses?queue=due&selectedTransfer=one&selectedTransfer=two";
  expect(transferReturn(href)).toBe(href);
  expect(transferReturn("//example.com/expenses")).toBeUndefined();
  expect(transferReturn("https://example.com")).toBeUndefined();
});
it("keeps an unmatched name in the request without offering a partner write", () => {
  const html = renderToStaticMarkup(
    <PartnerPicker
      id="payee"
      partners={[]}
      selectedId=""
      allowCreate={false}
      freeName="架空の制作室"
      onSelect={() => {}}
      onCreated={() => {}}
    />,
  );
  expect(html).toContain("架空の制作室");
  expect(html).not.toContain("追加");
});

it("requires an actual send before a reminder", () => {
  const invoice = { status: "issued" as const, overdue: true, balance: 100n, sentAt: null };
  expect(shouldRemind(invoice)).toBe(false);
  expect(shouldRemind({ ...invoice, status: "sent", sentAt: new Date() })).toBe(true);
  expect(shouldRemind({ ...invoice, status: "paid", sentAt: new Date(), balance: 0n })).toBe(false);
});
it("recalculates an expired due date from the issue date", () => {
  expect(suggestedDueDate("invoice", "2027-01-02", "2026-11-01")).toBe("2027-02-28");
  expect(suggestedDueDate("invoice", "2027-01-02", "2026-12-01")).toBe("2027-01-31");
});
it("distinguishes a missing amount from an invalid format", () => {
  expect(lineAmountErrors("", " ")).toEqual({
    quantity: "数量を入力してください",
    unitPrice: "単価を入力してください",
  });
  expect(lineAmountErrors("0", "1.234").quantity).toContain("確認");
  expect(lineAmountErrors("0", "1.234").unitPrice).toContain("小数");
});
