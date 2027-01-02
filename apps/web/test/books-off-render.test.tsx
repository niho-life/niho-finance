import type * as Db from "@niho-finance/db";
import type { InvoiceDetail } from "@niho-finance/db";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { BooksProvider } from "@/components/app-shell/books-context";
import Receipt from "@/app/(app)/sales/receipts/[id]/page";
import Payable from "@/app/(app)/payables/[id]/page";
import { PaymentsSection } from "@/app/(app)/invoices/_components/payments-section";

const state = vi.hoisted(() => ({ books: true, fee: 0n, withheld: 0n }));
const day = "2027-01-01";
const params = { params: Promise.resolve({ id: "sample" }), searchParams: Promise.resolve({}) };
vi.mock("@/lib/authz", () => ({ authorize: vi.fn() }));
vi.mock("@/lib/data", () => ({
  loadCompanyFeatures: () => state,
  db: () => ({
    receipt: { findUnique: () => ({ delivery: null }) },
    auditLog: { findFirst: () => null, findMany: () => [] },
  }),
}));
vi.mock("@niho-finance/db", async (original) => ({
  ...(await original<typeof Db>()),
  getReceiptPdfDataById: () => ({
    receipt: {
      standalone: true,
      number: "R1",
      issueDate: day,
      amount: 1000n,
      pdfDocumentId: "pdf",
    },
    recipient: { name: "架空顧客" },
  }),
  customerMailReturns: () => [],
  documentMailScheduleSummary: () => null,
  listDocumentMailAttachments: () => [],
  listReceiptLinkCandidates: () => [],
  loadPayableHistory: () => [],
  getPayableDetail: () => ({
    actions: {},
    expenses: [],
    document: { id: "sample", replacedById: "replacement" },
    registration: { id: "registration", no: 1 },
    state: "paid",
    invoiceDate: day,
    amount: 1000n,
    remaining: 0n,
    payments: [
      {
        entryId: "payment",
        no: 2,
        paidOn: day,
        amount: 1000n,
        applied: 1000n,
        fee: state.fee,
        withheld: state.withheld,
      },
    ],
  }),
}));
vi.mock("@/app/(app)/invoices/_components/payment-controls", () => ({}));
vi.mock("@/app/(app)/invoices/_components/receipt-section", () => ({
  VoidReceiptButton: () => null,
}));
vi.mock("@/app/(app)/invoices/_components/mail-attachments", () => ({
  MailAttachments: () => null,
}));
vi.mock("@/app/(app)/sales/send/schedule-controls", () => ({ ScheduleControls: () => null }));
vi.mock("@/app/(app)/sales/receipts/[id]/delivery-actions", () => ({
  ReceiptDeliveryAction: () => null,
}));
vi.mock("@/app/(app)/sales/receipts/[id]/receipt-link-form", () => ({
  ReceiptLinkForm: () => <button>取引に紐づける</button>,
}));
vi.mock("@/app/(app)/payables/_components/payment-controls", () => ({}));
vi.mock("@/app/(app)/payables/_components/payable-operations", () => ({}));
vi.mock("@/app/(app)/payables/_components/fee-withholding-fields", () => ({}));
vi.mock("@/app/(app)/payables/_components/payable-history", () => ({ PayableHistory: () => null }));
vi.mock("@/components/ui/more-menu", () => ({ MoreMenu: () => null }));

it("帳簿が入なら単独領収書の関連取引と紐づけを表示する", async () => {
  state.books = true;
  const html = renderToStaticMarkup(await Receipt(params));
  expect(html).toContain("関連する取引・書類");
  expect(html).toContain("取引に紐づける");
});

it.each([
  { books: true, fee: 0n, withheld: 0n },
  { books: false, fee: 50n, withheld: 0n },
  { books: false, fee: 0n, withheld: 100n },
])("入金と支払の小画面の行を表示する $books $fee $withheld", async (values) => {
  Object.assign(state, values);
  const detail = {
    actions: { blocked: {} },
    payments: [
      {
        id: "deposit",
        paidOn: day,
        amount: 1000n,
        applied: 1000n,
        fee: state.fee,
        journalEntry: { id: "deposit", no: 3 },
      },
    ],
  } as unknown as InvoiceDetail;
  const income = renderToStaticMarkup(
    <BooksProvider enabled={state.books}>
      <PaymentsSection detail={detail} books={state.books} />
    </BooksProvider>,
  );
  const expense = renderToStaticMarkup(
    <BooksProvider enabled={state.books}>{await Payable(params)}</BooksProvider>,
  );
  if (state.books) {
    expect(income.match(/href="\/entries\/deposit"/g)).toHaveLength(2);
    expect(expense.match(/href="\/entries\/payment"/g)).toHaveLength(2);
  } else {
    expect(income + expense).not.toContain("/entries/");
    if (state.fee) {
      expect(income).toContain("手数料 50");
      expect(expense).toContain("手数料 50");
    } else expect(expense).toContain("源泉 100");
  }
});
