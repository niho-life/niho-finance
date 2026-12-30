import type { InvoiceDetail } from "@niho-finance/db";
import { describe, expect, it } from "vitest";
import { invoicePdfFileNames, toInvoicePdfData } from "@/lib/pdf/invoice";
import { recipientAddressee } from "@/lib/recipient-addressee";

describe("customer invoice document boundary", () => {
  it("projects only printable fields and leaves the internal memo behind", () => {
    const detail = {
      docType: "invoice",
      number: "INV-2026-0001",
      status: "issued",
      title: "架空の作業",
      issueDate: "2026-12-15",
      revenueDate: "2026-11-30",
      invoiceRounding: "up",
      dueDate: "2027-01-31",
      pricesIncludeTax: false,
      note: null,
      paymentMethod: "bank_transfer",
      internalMemo: "社内だけの内容",
      issuer: { contactName: "架空担当" },
      recipient: { name: "架空商会", honorific: "company" },
      qualified: false,
      lines: [],
      rates: [],
      hasReducedRate: false,
      total: 0n,
      voidReason: null,
    } as unknown as InvoiceDetail;

    const pdfData = toInvoicePdfData(detail);
    expect(pdfData).not.toHaveProperty("internalMemo");
    expect(pdfData).not.toHaveProperty("revenueDate");
    expect(pdfData).not.toHaveProperty("invoiceRounding");
    expect(pdfData).toMatchObject({
      paymentMethod: "bank_transfer",
      recipient: { honorific: "company" },
      issuer: { contactName: "架空担当" },
    });
    expect(invoicePdfFileNames(pdfData).utf8FileName).toContain("架空商会御中_");
  });

  it("renders the selected honorific without changing the contact line convention", () => {
    expect(recipientAddressee("架空商会", null, "御中", "individual").name).toBe("架空商会 様");
    expect(recipientAddressee("架空商会", null, "御中", "none").name).toBe("架空商会");
    expect(recipientAddressee("架空商会", "架空担当", "御中", "company")).toMatchObject({
      name: "架空商会",
      contactLine: "ご担当　架空担当様",
    });
  });
});
