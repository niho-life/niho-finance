import { getPrismaClient, invoiceDraftSchema, loadInvoiceFormOptions } from "@niho-finance/db";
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
      pricesIncludeTax: input.pricesIncludeTax,
      taxRules: options.taxRules,
    });
    const invoice = draftDocument(
      {
        docType: input.docType,
        recipientContactName: input.recipientContactName,
        recipientHonorific: input.recipientHonorific ?? "company",
        title: input.title,
        note: input.note,
        issueDate: input.issueDate,
        dueDate: input.dueDate,
        pricesIncludeTax: input.pricesIncludeTax,
        paymentMethod: input.paymentMethod ?? "",
        deliveryDeadline: input.deliveryDeadline,
        deliveryPlace: input.deliveryPlace,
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
