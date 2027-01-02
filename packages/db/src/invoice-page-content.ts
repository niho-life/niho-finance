/** The complete public JSON contract. PDF references and request metadata stay outside it. */
export interface InvoicePageContent {
  status: "unpaid" | "partial" | "paid" | "void";
  issuer: string;
  address: string;
  logo: string | null;
  number: string;
  title: string | null;
  recipient: string;
  issueDate: string;
  dueDate: string | null;
  paidOn: string | null;
  total: string;
  balance: string | null;
  bank: string | null;
  cardUrl: string | null;
  hasReceipt: boolean;
}
