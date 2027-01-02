import { expect, it } from "vitest";
import {
  cardAmountProblem,
  cardPaymentProblem,
  wantsCardLinkActive,
  needsInvoiceCardLink,
} from "../src";
import { invoicePaymentInstructions } from "@niho-finance/ledger";
import { invoicePaymentMethodsSchema } from "../src/schemas/invoicing";

it("checks payment methods and the inclusive limits in yen", () => {
  for (const invalid of [[], ["cash"], ["other"]])
    expect(invoicePaymentMethodsSchema.safeParse(invalid).success).toBe(false);
  for (const amount of [49n, 100000000n]) expect(cardAmountProblem(amount)).toContain("50 円");
  for (const amount of [50n, 99999999n]) expect(cardAmountProblem(amount)).toBeNull();
  const invoice = { docType: "invoice" as const, paymentMethods: ["card"] };
  expect(needsInvoiceCardLink(invoice, null)).toBe(true);
  expect(needsInvoiceCardLink(invoice, { skippedAt: new Date(), url: null })).toBe(false);
  expect(invoicePaymentInstructions({ ...invoice, paymentMethods: [] })).toMatchObject({
    legacy: true,
    bank: true,
  });
  expect(
    invoicePaymentInstructions({ ...invoice, paymentMethods: [], cardPaymentSkipped: true }),
  ).toMatchObject({ legacy: false, bank: true, card: false });
});

it("only accepts an unpaid invoice and never reopens a consumed card session", () => {
  for (const status of ["issued", "sent"] as const) {
    expect(wantsCardLinkActive(status, false, false, false)).toBe(true);
    expect(wantsCardLinkActive(status, true, false, false)).toBe(false);
    expect(wantsCardLinkActive(status, false, true, false)).toBe(false);
  }
  expect(wantsCardLinkActive("void", false, false, false)).toBe(false);
  expect(wantsCardLinkActive("paid", false, false, false)).toBe(false);
});

it("explains the reason a card payment needs review", () => {
  const input = {
    status: "issued" as const,
    amount: 500n,
    total: 500n,
    balance: 500n,
    closed: false,
    matches: true,
  };
  expect(cardPaymentProblem(input)).toBeNull();
  expect(cardPaymentProblem({ ...input, balance: 0n })).toContain("二重");
  expect(cardPaymentProblem({ ...input, amount: 400n })).toContain("金額");
  expect(cardPaymentProblem({ ...input, status: "void" })).toContain("無効");
  expect(cardPaymentProblem({ ...input, closed: true })).toContain("締め");
  expect(cardPaymentProblem({ ...input, matches: false })).toContain("口座");
});
