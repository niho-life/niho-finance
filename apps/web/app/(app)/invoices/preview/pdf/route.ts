import {
  getInvoiceDetail,
  getPrismaClient,
  invoiceDraftSchema,
  loadInvoiceFormOptions,
  todayInJapan,
} from "@niho-finance/db";
import { computeInvoiceTotals, LedgerValidationError } from "@niho-finance/ledger";
import { authorizeRoute } from "@/lib/authz";
import { pdfResponse } from "@/lib/pdf/download";
import { invoicePdfFileNames, renderInvoicePdf } from "@/lib/pdf/invoice";
import { draftDocument } from "../../_lib/draft-document";

export const runtime = "nodejs";

function problem(error: string, status = 422) {
  return Response.json({ error }, { status, headers: { "cache-control": "no-store" } });
}

/** A PDF of the current inputs. It doesn't create, edit or issue an invoice. */
export async function POST(request: Request) {
  const denied = await authorizeRoute("accountant", { json: true, registerFirstOwner: false });
  if (denied) return denied;
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return problem("入力内容を読み取れませんでした", 400);
  }
  const parsed = invoiceDraftSchema.safeParse(raw);
  if (!parsed.success) {
    return problem(parsed.error.issues[0]?.message ?? "入力内容を確認してください");
  }
  const input = parsed.data;
  const options = await loadInvoiceFormOptions(getPrismaClient(), {
    includeIds: [input.partnerId],
  });
  const partner = options.partners.find((item) => item.id === input.partnerId && item.isActive);
  if (!partner) return problem("有効な取引先を選んでください");
  try {
    const amountLines = input.lines.filter((line) => line.kind === "amount");
    if (input.docType === "invoice" && amountLines.length === 0) {
      return problem("請求書の発行には金額のある行を 1 行以上入れてください");
    }
    const totals = computeInvoiceTotals(amountLines, {
      issueDate: input.issueDate,
      revenueDate: input.revenueDate,
      rounding: partner.invoiceRounding ?? options.billing?.invoiceRounding,
      pricesIncludeTax: input.pricesIncludeTax,
      taxRules: options.taxRules,
    });
    let supplierDetails = null;
    if (input.docType === "payment_notice") {
      const id =
        typeof raw === "object" && raw !== null && "previewInvoiceId" in raw
          ? raw.previewInvoiceId
          : null;
      if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(id))
        return problem("支払通知書の下書きを開き直してください");
      const saved = await getInvoiceDetail(getPrismaClient(), id, { today: todayInJapan() });
      if (
        !saved ||
        saved.docType !== "payment_notice" ||
        saved.status !== "draft" ||
        saved.partnerId !== input.partnerId ||
        saved.total !== totals.total ||
        saved.supplierDetails?.kind !== "notice"
      )
        return problem("支払通知書の下書きを読み込み直してください");
      supplierDetails = saved.supplierDetails;
    }
    const invoice = draftDocument(
      {
        docType: input.docType,
        advance: input.advance,
        advances: input.advances?.map((a) => ({
          invoiceId: a.invoiceId,
          number: a.number ?? "",
          name: a.name ?? "",
          amount: String(a.amount),
        })),
        recipientContactName: input.recipientContactName,
        recipientHonorific: input.recipientHonorific ?? "company",
        title: input.title,
        note: input.note,
        issueDate: input.issueDate,
        dueDate: input.dueDate,
        pricesIncludeTax: input.pricesIncludeTax,
        paymentMethods:
          input.docType === "invoice"
            ? (input.paymentMethods ?? options.paymentMethods)
            : undefined,
        paymentMethod: input.paymentMethod ?? "",
        deliveryDate: input.deliveryDate,
        deliveryDeadline: input.deliveryDeadline,
        deliveryPlace: input.deliveryPlace,
        supplierDetails,
        issuerContactName: input.issuerContactName ?? "",
        lines: input.lines.map((line) =>
          line.kind === "text"
            ? line
            : { ...line, kind: "amount" as const, unit: line.unit ?? null },
        ),
      },
      options,
      partner,
      totals,
    );
    const { fileName, utf8FileName } = invoicePdfFileNames(invoice);
    return pdfResponse(await renderInvoicePdf(invoice), fileName, utf8FileName);
  } catch (error) {
    if (error instanceof LedgerValidationError) return problem(error.message);
    throw error;
  }
}
