import type { ReceiptPdfData } from "@niho-finance/db";
import {
  computeInvoiceTotals,
  invoiceRateLabel,
  STANDARD_TAX_RATE_RULES,
} from "@niho-finance/ledger";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { withDocumentPdf } from "@/lib/documents/thumbnail";
import { normalizeInvoiceSeal } from "@/lib/invoice-seal";
import { renderInvoicePdf, type InvoicePdfData } from "@/lib/pdf/invoice";
import { receiptPdfFileNames, renderReceiptPdf } from "@/lib/pdf/receipt";
import { recipientAddressee } from "@/lib/recipient-addressee";

/** A fictional receipt of a 適格請求書 (10% and 8%, 18 §3.2's fixture), issued on 2026-12-15. */
function receiptData(overrides: Partial<ReceiptPdfData["receipt"]> = {}): ReceiptPdfData {
  return {
    receipt: {
      id: "01RECEIPT0000000000000000A",
      invoiceId: "01INVOICE0000000000000000A",
      journalEntryId: null,
      standalone: false,
      recipientPartnerId: null,
      recipientEmail: null,
      title: null,
      transactionDate: null,
      number: "RC-2026-0001",
      issueDate: "2026-12-15",
      receivedOn: "2026-12-10",
      amount: 138_622n,
      proviso: "架空サイトの開発 の代金として",
      note: null,
      recipientName: "架空デザイン合同会社",
      pdfDocumentId: null,
      issuedAt: new Date("2026-12-15T01:00:00Z"),
      issuedBy: "owner@example.com",
      voided: false,
      voidedAt: null,
      voidReason: null,
      ...overrides,
    },
    invoice: {
      id: "01INVOICE0000000000000000A",
      number: "INV-2026-0001",
      title: "架空サイトの開発",
    },
    sale: null,
    recipient: { name: "架空デザイン合同会社", address: "架空県架空市 1-2-3", contactName: null },
    issuer: {
      name: "架空商会株式会社",
      address: "架空県架空町 4-5-6",
      representative: "代表取締役 架空 太郎",
      contactName: null,
      invoiceRegistrationNumber: "T9999999999999",
      invoiceRegisteredOn: "2026-11-02",
      qualified: true,
      bankAccount: null,
    },
    qualified: true,
    rates: [
      {
        taxCategoryCode: "sales_10",
        ratePercent: 10,
        reduced: false,
        taxable: true,
        lineCount: 3,
        subtotal: 125_005n,
        amountExclusive: 125_005n,
        taxAmount: 12_500n,
        amountInclusive: 137_505n,
        label: "10%",
      },
      {
        taxCategoryCode: "sales_8r",
        ratePercent: 8,
        reduced: true,
        taxable: true,
        lineCount: 1,
        subtotal: 1_035n,
        amountExclusive: 1_035n,
        taxAmount: 82n,
        amountInclusive: 1_117n,
        label: "8%（軽減）",
      },
    ],
    amountExclusive: 126_040n,
    taxTotal: 12_582n,
    stampNote: "電子領収書につき収入印紙は不要です",
  };
}

const header = (bytes: Uint8Array) => new TextDecoder().decode(bytes.slice(0, 5));

it("normalizes and embeds a PNG seal in invoices and receipts", async () => {
  const raw = await sharp({
    create: { width: 987, height: 987, channels: 4, background: "#99223388" },
  })
    .png()
    .toBuffer();
  const file = (data: Uint8Array<ArrayBuffer>) =>
    new File([data], "seal.png", { type: "image/png" });
  await expect(
    normalizeInvoiceSeal(file(new TextEncoder().encode("not a PNG"))),
  ).rejects.toMatchObject({ field: "sealImage" });
  const png = await normalizeInvoiceSeal(file(new Uint8Array(raw)));
  expect(await sharp(png).metadata()).toMatchObject({ width: 240, height: 240, hasAlpha: true });
  const receipt = receiptData();
  receipt.recipient.contactName = "架空担当";
  receipt.issuer.sealImage = `data:image/png;base64,${png.toString("base64")}`;
  const receiptPdf = await renderReceiptPdf(receipt);
  const invoicePdf = await renderInvoicePdf(invoiceData(receipt));
  for (const pdf of [invoicePdf, receiptPdf]) {
    expect(Buffer.from(pdf).toString("latin1")).toMatch(/\/Subtype\s+\/Image/);
  }
}, 30_000);

function invoiceData(receipt: ReceiptPdfData): InvoicePdfData {
  return {
    docType: "invoice",
    number: receipt.invoice!.number,
    status: "issued",
    title: receipt.invoice!.title,
    issueDate: receipt.receipt.issueDate,
    dueDate: null,
    pricesIncludeTax: false,
    note: null,
    paymentMethod: "bank_transfer",
    issuer: {
      ...receipt.issuer,
      buildingName: null,
      contactName: receipt.issuer.contactName ?? null,
    },
    recipient: {
      ...receipt.recipient,
      honorific: "company",
      partnerId: "fake-partner",
      email: null,
      partnerIsActive: true,
    },
    qualified: receipt.qualified,
    lines: [{ kind: "text", date: null, name: "納品日は別途調整します" }],
    rates: receipt.rates,
    hasReducedRate: true,
    total: receipt.receipt.amount,
    voidReason: null,
  };
}

it("wraps the card URL and keeps the full link destination in the PDF", async () => {
  const url = "https://pay.example.invalid/" + "a".repeat(144);
  const pdf = await renderInvoicePdf({
    ...invoiceData(receiptData()),
    paymentMethods: ["card"],
    cardPaymentUrl: url,
  });
  await withDocumentPdf(new Uint8Array(pdf), async (document) => {
    const page = await document.getPage(1);
    const annotations = (await page.getAnnotations()) as { subtype: string; url?: string }[];
    const links = annotations.filter((item) => item.subtype === "Link");
    expect(links.length).toBeGreaterThan(0);
    expect(links.every((item) => item.url === url)).toBe(true);
    const { items } = await page.getTextContent();
    const lines = items.flatMap((item) => ("str" in item ? [item.str] : []));
    expect(lines.join("").replaceAll(/\s/g, "")).toContain(url);
    expect(lines.filter((line) => line.includes("aaaa")).length).toBeGreaterThan(1);
    expect(lines.join("")).not.toContain("振込先");
  });
}, 30_000);

it("marks 8% and 1% alike on an invoice, and prints a tax of 0 yen", async () => {
  const receipt = receiptData();
  const line = (name: string, unitPrice: string, taxCategoryCode: string, reduced: boolean) => ({
    kind: "amount" as const,
    name,
    quantity: "1",
    unit: null,
    unitPrice,
    amount: BigInt(unitPrice),
    taxCategoryCode,
    date: null,
    reduced,
  });
  const lines = [
    line("架空の容器", "1000", "sales_10", false),
    line("架空の新聞", "1000", "sales_8r", true),
    line("架空の弁当", "99", "sales_1r", true),
  ];
  const totals = computeInvoiceTotals(
    lines.map((item) => ({
      quantity: 100n,
      unitPrice: item.amount,
      taxCategoryCode: item.taxCategoryCode,
    })),
    { pricesIncludeTax: false, issueDate: "2027-04-01", taxRules: STANDARD_TAX_RATE_RULES },
  );
  const pdf = await renderInvoicePdf({
    docType: "invoice",
    number: "INV-2027-0001",
    status: "issued",
    title: null,
    issueDate: "2027-04-01",
    dueDate: null,
    pricesIncludeTax: false,
    note: null,
    paymentMethod: "bank_transfer",
    issuer: { ...receipt.issuer, buildingName: null, contactName: null },
    recipient: {
      ...receipt.recipient,
      honorific: "company",
      partnerId: "fake-partner",
      email: null,
      partnerIsActive: true,
    },
    qualified: true,
    lines,
    rates: totals.rates.map((rate) => ({ ...rate, label: invoiceRateLabel(rate) })),
    hasReducedRate: true,
    total: totals.total,
    voidReason: null,
  });
  const text = await withDocumentPdf(new Uint8Array(pdf), async (document) => {
    const { items } = await (await document.getPage(1)).getTextContent();
    return items
      .map((item) => ("str" in item ? item.str : ""))
      .join("")
      .replaceAll(/\s/g, "");
  });
  expect(text).toContain("※は軽減税率の対象です");
  for (const printed of [
    "架空の弁当※",
    "10%消費税100円",
    "8%（軽減）消費税80円",
    "1%（軽減）対象99円",
    "1%（軽減）消費税0円",
    "合計2,279円",
  ])
    expect(text).toContain(printed);
}, 30_000);

describe("receipt PDF (18 §15.2)", () => {
  it("draws a receipt in force and a void one", async () => {
    const bytes = await renderReceiptPdf(receiptData());
    expect(header(bytes)).toBe("%PDF-");
    expect(bytes.byteLength).toBeGreaterThan(2_000);

    const voided = await renderReceiptPdf(
      receiptData({ voided: true, voidedAt: new Date(), voidReason: "宛名の誤り" }),
    );
    expect(header(voided)).toBe("%PDF-");
  }, 30_000);

  it("draws a 区分記載 receipt without the registration number", async () => {
    const data = receiptData();
    const bytes = await renderReceiptPdf({
      ...data,
      qualified: false,
      issuer: { ...data.issuer, qualified: false, invoiceRegistrationNumber: null },
      stampNote: null,
    });
    expect(header(bytes)).toBe("%PDF-");
  }, 30_000);

  it.each(["架空担当者".repeat(20), "W".repeat(100)])(
    "fits a long addressee on one A4 page",
    async (contactName) => {
      const data = receiptData();
      data.recipient.name = "架空デザイン".repeat(15);
      data.recipient.contactName = contactName;
      const pdf = await renderReceiptPdf(data);
      expect(
        Buffer.from(pdf)
          .toString("latin1")
          .match(/\/Type\s*\/Page\b/g),
      ).toHaveLength(1);
    },
    30_000,
  );

  it("names the files like the NIHO app's receipts", () => {
    expect(receiptPdfFileNames(receiptData())).toEqual({
      fileName: "RC-2026-0001.pdf",
      utf8FileName: "20261215-架空デザイン合同会社様_領収書_RC-2026-0001.pdf",
    });
  });
});

describe("document addressee", () => {
  it("addresses the contact without repeating the honorific", () => {
    for (const contact of ["　架空担当 ", "架空担当様"]) {
      expect(recipientAddressee("架空デザイン合同会社", contact, "御中")).toEqual({
        name: "架空デザイン合同会社",
        contactLine: "ご担当　架空担当様",
      });
    }
  });

  it("uses the document's organization honorific when the contact is blank", () => {
    expect(recipientAddressee("架空デザイン合同会社", "　", "御中")).toEqual({
      name: "架空デザイン合同会社 御中",
      contactLine: null,
    });
    expect(recipientAddressee("架空デザイン合同会社", null, "様")).toEqual({
      name: "架空デザイン合同会社 様",
      contactLine: null,
    });
  });
});

it("prints the advance without tax details and the final amount after deduction", async () => {
  const receipt = receiptData();
  const text = async (advance: boolean) => {
    const amount = advance ? 330000n : 1100000n;
    const pdf = await renderInvoicePdf({
      docType: "invoice",
      advance,
      number: "INV-2026-0002",
      status: "issued",
      title: "架空の制作",
      issueDate: "2026-12-15",
      dueDate: null,
      pricesIncludeTax: true,
      note: null,
      paymentMethod: "bank_transfer",
      issuer: { ...receipt.issuer, buildingName: null, contactName: null },
      recipient: {
        ...receipt.recipient,
        honorific: "company",
        partnerId: "fake",
        email: null,
        partnerIsActive: true,
      },
      qualified: true,
      lines: [
        {
          kind: "amount",
          name: "着手金",
          date: null,
          unit: null,
          quantity: "1",
          unitPrice: amount,
          taxCategoryCode: "sales_10",
          amount,
          reduced: false,
        },
      ],
      rates: receipt.rates,
      hasReducedRate: false,
      total: amount,
      voidReason: null,
      advances: advance
        ? []
        : [{ invoiceId: "fake", number: "INV-2026-0001", name: "着手金", amount: "330000" }],
    });
    return withDocumentPdf(pdf, async (document) => {
      const { items } = await (await document.getPage(1)).getTextContent();
      return items
        .map((item) => ("str" in item ? item.str : ""))
        .join("")
        .replaceAll(/\s/g, "");
    });
  };
  const deposit = await text(true);
  expect(deposit).toContain("前受金");
  expect(deposit).not.toMatch(/登録番号|消費税12,500|税率|数量|単価/);
  expect(await text(false)).toMatch(
    /合計1,100,000円前受金INV-2026-0001−330,000円今回の請求額770,000円/,
  );
});
