import { expect, it, vi } from "vitest";
import { bookStatements, requireStatements } from "../src/book-statements";
import {
  cardAmountProblem,
  checkInvoiceCardPayment,
  SettingsError,
  cardPaymentProblem,
  wantsCardLinkActive,
  needsInvoiceCardLink,
  listSales,
  type Db,
} from "../src";
import { invoiceCardAmount, invoicePaymentInstructions } from "@niho-finance/ledger";
import { invoicePaymentMethodsSchema } from "../src/schemas/invoicing";

it("checks payment methods and the inclusive limits in yen", () => {
  for (const invalid of [[], ["cash"], ["other"]])
    expect(invoicePaymentMethodsSchema.safeParse(invalid).success).toBe(false);
  for (const amount of [49n, 100000000n]) expect(cardAmountProblem(amount)).toContain("50 円");
  for (const amount of [50n, 99999999n]) expect(cardAmountProblem(amount)).toBeNull();
  const invoice = { docType: "invoice" as const, paymentMethods: ["card"] };
  expect(needsInvoiceCardLink(invoice, null)).toBe(true);
  expect(needsInvoiceCardLink(invoice, { skippedAt: new Date(), url: null })).toBe(false);
  // What the 前受金 leave to pay, not the total, and nothing at all when they cover it.
  expect(invoiceCardAmount(1100000n, [{ amount: "330000" }])).toBe(770000n);
  expect(invoiceCardAmount(1100000n, [])).toBe(1100000n);
  for (const [amount, card] of [
    ["330000", true],
    ["1100000", false],
  ] as const)
    expect(
      invoicePaymentInstructions({ ...invoice, total: 1100000n, advances: [{ amount }] }).card,
    ).toBe(card);
  expect(invoicePaymentInstructions({ ...invoice, paymentMethods: [] })).toMatchObject({
    legacy: true,
    bank: true,
  });
  expect(
    invoicePaymentInstructions({ ...invoice, paymentMethods: [], cardPaymentSkipped: true }),
  ).toMatchObject({ legacy: false, bank: true, card: false });
});

it("excludes missing payment pages from bulk delivery while keeping receivables", async () => {
  const invoice = {
    docType: "invoice",
    status: "issued",
    number: "INV-2027-0001",
    partner: { name: "架空商会" },
    issueDate: new Date("2027-01-01"),
    dueDate: null,
    sentAt: null,
    total: 100n,
    payments: [],
    journalEntry: { status: "posted" },
    mailSchedules: [],
    convertedTo: [],
    consolidatedInto: [],
    paymentMethods: ["card"],
  };
  const db = {
    invoice: {
      findMany: () =>
        Promise.resolve([
          { ...invoice, id: "failed", cardLink: { url: null, skippedAt: null } },
          {
            ...invoice,
            id: "ready",
            cardLink: { url: "https://pay.example.invalid/link", skippedAt: null },
          },
          { ...invoice, id: "skipped", cardLink: { url: null, skippedAt: new Date() } },
          { ...invoice, id: "legacy", paymentMethods: [], cardLink: null },
        ]),
    },
  } as unknown as Db;
  const sales = await listSales(db, {
    type: "invoice",
    queue: "unsent",
    today: "2027-01-01",
    page: 1,
    books: false,
  });
  expect(sales.counts.unsent).toBe(3);
  expect(sales.counts.receivable).toBe(4);
  expect(sales.rows.map((row) => row.id).sort()).toEqual(["legacy", "ready", "skipped"]);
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

// An app with invoicing only has no wallet to sync.
const withBooks = it.skipIf(!bookStatements());
withBooks("uses one wallet sync for a batch, with a deadline and a failure", async () => {
  const secretName = "NIHO_FINANCE_STRIPE_TEST_BATCH";
  vi.stubEnv(secretName, "fake-read");
  const link = {
    invoiceId: "one",
    paidAt: null,
    stripeAccountLink: { walletId: "stripe", secretName },
  };
  const findMany = vi.fn().mockResolvedValue([link, { ...link, invoiceId: "two" }]);
  const db = {
    $connect: vi.fn(),
    $transaction: vi.fn(),
    invoiceCardLink: { findMany },
  } as unknown as Db;
  const sync = vi.spyOn(requireStatements(), "syncStripeWallet");
  const check = () =>
    checkInvoiceCardPayment(db, ["one", "two"], { actor: "system", timeoutMs: 50 });
  try {
    findMany.mockResolvedValueOnce([]);
    expect(await check()).toBe("unpaid");
    expect(sync).not.toHaveBeenCalled();
    sync.mockRejectedValueOnce(new SettingsError("fake"));
    expect(await check()).toBe("unknown");
    expect(sync).toHaveBeenCalledOnce();
    sync.mockRejectedValueOnce(new TypeError("fake"));
    await expect(check()).rejects.toThrow(TypeError);
    sync.mockImplementationOnce(() => new Promise(() => {}));
    expect(await check()).toBe("unknown");
  } finally {
    sync.mockRestore();
    vi.unstubAllEnvs();
  }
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
