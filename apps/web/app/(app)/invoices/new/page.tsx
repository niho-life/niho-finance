import { documentDeal, documentOrder } from "@/lib/document-deals";
import { actionReturn } from "@/lib/action-center-view";
import {
  loadInvoiceDraftInput,
  orderInvoiceLines,
  getInvoiceDetail,
  partialBillingLines,
  loadInvoiceFormOptions,
  listDocumentPresets,
  todayInJapan,
  type InvoiceDraftFormValues,
} from "@niho-finance/db";
import {
  canConvertInvoice,
  copiedDocumentLines,
  defaultDueDate,
  INVOICE_CONVERSIONS,
  INVOICE_DOC_TYPE_LABELS,
  isDraftInvoiceNumber,
  isInvoiceDocType,
  isSupplierDocument,
  type CalendarDate,
  type InvoiceDocType,
} from "@niho-finance/ledger";
import { formatAmountDisplay } from "@/lib/format";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { db, loadCompanyFeatures } from "@/lib/data";
import { DocTypeSwitch } from "../_components/doc-type-switch";
import { suggestedDueDate } from "../_lib/suggested-due-date";
import { InvoiceForm } from "../_components/invoice-form";
import { detailHref, documentName, listContext, listHref } from "../_components/list-query";

export const metadata: Metadata = { title: "書類の作成" };

function blankValues(docType: InvoiceDocType, today: CalendarDate): InvoiceDraftFormValues {
  return {
    docType,
    partnerId: "",
    recipientContactName: "",
    recipientHonorific: "company",
    title: "",
    issueDate: today,
    dueDate: defaultDueDate(docType, today) ?? "",
    pricesIncludeTax: false,
    note: "",
    paymentMethod: "",
    issuerContactName: "",
    internalMemo: "",
    revenueAccountId: "",
    segmentId: "",
    sourceInvoiceId: "",
    lines: [],
  };
}

function param(value: string | string[] | undefined): string | null {
  const first = Array.isArray(value) ? value[0] : value;
  return first && first.length <= 64 ? first : null;
}

/**
 * 新規 (18 §8): `?type=` 請求書 / 見積書 / 納品書; `?from=` a conversion of an issued document (the
 * source's partner, title, lines, note and accounts, dated today); `?copy=` a copy of the same type
 * (「<番号> の再発行」 at the head of the note when the source is void).
 */
export default async function NewInvoicePage({ searchParams }: PageProps<"/invoices/new">) {
  const query = await searchParams;
  const origin = actionReturn(query.actionReturn);
  const listQuery = listContext(query.list);
  const typeParam = isInvoiceDocType(param(query.type))
    ? (param(query.type) as InvoiceDocType)
    : null;
  const orderId = param(query.order);
  let orderDealId: string | undefined;
  const fromId = param(query.from);
  const copyId = param(query.copy);
  const prisma = await db();
  const today = todayInJapan();

  let docType: InvoiceDocType = typeParam ?? "invoice";
  let initial = blankValues(docType, today);
  if (param(query.type) === "advance") {
    if (orderId || fromId) notFound();
    initial.advance = true;
    initial.pricesIncludeTax = true;
    initial.lines = [
      {
        kind: "amount",
        date: "",
        name: "着手金",
        quantity: "1",
        unit: "",
        unitPrice: "",
        taxCategoryCode: "sales_out",
      },
    ];
  }
  let sourceNote: string | null = null;
  let billingLimit: bigint | null = null;
  let billingError: string | null = null;
  let back = { href: listHref(listQuery), label: "売上・請求" };

  if (docType === "payment_notice" && !copyId) notFound();

  if (orderId) {
    if (
      fromId ||
      copyId ||
      !(await loadCompanyFeatures()).invoicing ||
      !(docType === "delivery" || docType === "invoice")
    )
      notFound();
    const input = await documentOrder(prisma, orderId, docType);
    if (!input) notFound();
    orderDealId = input.dealId;
    back = { href: "/customers/orders/" + orderId, label: "受注" };
    if (!input.partnerId || !input.lines.some((l) => l.kind === "amount")) redirect(back.href);
    initial = {
      ...initial,
      title: input.title,
      partnerId: input.partnerId,
      pricesIncludeTax: input.pricesIncludeTax,
      lines: input.lines.filter((line) => line.quantity !== "0"),
      orderLines: input.lines,
      dealOrderId: orderId,
      orderQuantities: input.quantities,
      revenueDate: input.revenueDate,
    };
  } else if (fromId) {
    const source = await loadInvoiceDraftInput(prisma, fromId);
    if (!source) notFound();
    const to =
      query.type === undefined
        ? INVOICE_CONVERSIONS[source.docType][0]
        : typeParam && canConvertInvoice(source.docType, typeParam)
          ? typeParam
          : null;
    const issued =
      source.status === "issued" || source.status === "sent" || source.status === "paid";
    back = { href: detailHref(source.id, listQuery), label: documentName(source) };
    if (!to || !issued) {
      return (
        <>
          <PageHeader title="書類の作成" back={origin?.back ?? back} />
          <EmptyState
            title={
              to
                ? `${documentName(source)} は発行していないため、変換できません`
                : `${INVOICE_DOC_TYPE_LABELS[source.docType]}からは変換できません`
            }
            action={
              <ButtonLink href={back.href} size="sm">
                元の書類へ戻る
              </ButtonLink>
            }
          />
        </>
      );
    }
    const detail =
      to === "invoice" || source.docType === "quote"
        ? await getInvoiceDetail(prisma, source.id, { today })
        : null;
    if (source.docType === "quote" && detail?.orderId)
      return (
        <EmptyState
          title="この見積書は受注になっています。受注から作ってください"
          action={<ButtonLink href={back.href}>元の書類へ戻る</ButtonLink>}
        />
      );
    if (source.values.dealOrderId) {
      const input = await orderInvoiceLines(prisma, source);
      if (!input.ordered) redirect(back.href);
      source.values.lines = input.lines;
      source.values.orderQuantities = input.quantities;
    }
    if (detail?.billing?.remaining === 0n) redirect(back.href);
    let partial: ReturnType<typeof partialBillingLines> | null = null;
    if (detail?.billing) {
      billingLimit = detail.billing.remaining;
      const raw = param(query.billing);
      const mode = param(query.mode);
      const value = raw && /^[0-9]{1,12}$/.test(raw) ? BigInt(raw) : null;
      const requested =
        mode === "percent"
          ? value && value <= 100n
            ? (detail.total * value) / 100n
            : null
          : mode === "amount"
            ? value
            : billingLimit;
      if (requested === null || requested <= 0n || requested > billingLimit) {
        billingError = `請求額を確認してください。残りは ${formatAmountDisplay(billingLimit)} 円です`;
      }
      const amount = billingError ? billingLimit : (requested ?? billingLimit);
      if (amount < detail.total)
        partial = partialBillingLines(detail.rates, amount, detail.issueDate);
    }
    docType = to;
    initial = {
      ...source.values,
      paymentMethods:
        to === "invoice" &&
        source.docType === "quote" &&
        source.values.paymentMethod &&
        source.values.paymentMethod !== "cash"
          ? [source.values.paymentMethod]
          : source.values.paymentMethods,
      docType: to,
      issueDate: today,
      revenueDate:
        to === "invoice" && source.docType === "delivery"
          ? source.values.deliveryDate || source.values.issueDate
          : "",
      dueDate: defaultDueDate(to, today) ?? "",
      sourceInvoiceId: source.id,
      ...(partial ? { lines: partial, pricesIncludeTax: true } : {}),
    };
    initial.lines = copiedDocumentLines(initial.lines, { to: initial, from: source.values });
    sourceNote = `${documentName(source)} から${INVOICE_DOC_TYPE_LABELS[to]}を作ります`;
  } else if (copyId) {
    const source = await loadInvoiceDraftInput(prisma, copyId);
    if (!source) notFound();
    docType = source.docType;
    source.values.advances = [];
    const reissue = source.status === "void" && !isDraftInvoiceNumber(source.number);
    const note = reissue
      ? [`${source.number} の再発行`, source.values.note].filter(Boolean).join("\n")
      : source.values.note;
    initial = {
      ...source.values,
      issueDate: today,
      revenueDate: reissue ? source.values.revenueDate : "",
      dueDate: suggestedDueDate(
        source.docType,
        today,
        reissue ? (source.values.revenueDate ?? today) : today,
      ),
      sourceInvoiceId: "",
      note,
    };
    if (!reissue) {
      initial.dealOrderId = undefined;
      initial.orderQuantities = undefined;
      initial.lines = initial.lines.map((line) => ({ ...line, orderLineId: undefined }));
    }
    initial.lines = copiedDocumentLines(initial.lines, { to: initial, from: source.values });
    back = { href: detailHref(source.id, listQuery), label: documentName(source) };
    sourceNote = `${documentName(source)} を複製します`;
  }

  if (!fromId && !copyId) initial.note = (await listDocumentPresets(prisma))[docType]?.note ?? "";
  const dealId = orderId ? null : param(query.deal);
  const customerId = param(query.customer);
  let deal =
    docType === "payment_notice"
      ? null
      : await documentDeal(
          prisma,
          fromId
            ? { from: fromId }
            : copyId
              ? { copy: copyId }
              : dealId && docType !== "delivery"
                ? { dealId }
                : customerId
                  ? { customerId }
                  : {},
        );
  if (orderId && deal) {
    const selected = deal.options.find((d) => d.id === orderDealId);
    if (selected)
      deal = { ...deal, inherited: { source: "受注 " + initial.title, deals: [selected.title] } };
  }
  if (
    !orderId &&
    !fromId &&
    !copyId &&
    !dealId &&
    deal?.partnerId &&
    (docType === "invoice" || docType === "quote")
  )
    initial.partnerId = deal.partnerId;
  const fromDeal = !orderId && !!deal?.title;
  if (fromDeal && deal) {
    initial.title = deal.title!;
    if (docType !== "purchase_order") initial.partnerId = deal.partnerId ?? "";
  }
  const options = await loadInvoiceFormOptions(prisma, {
    supplier: isSupplierDocument(docType),
    includeIds: [initial.partnerId, initial.revenueAccountId, initial.segmentId].filter(Boolean),
  });
  const recipient =
    (orderId || fromDeal || customerId) && options.partners.find((p) => p.id === initial.partnerId);
  if (recipient) {
    initial.recipientContactName = recipient.contactName ?? "";
    initial.recipientHonorific = recipient.recipientHonorific ?? "company";
  }
  const { segments: showSegments } = await loadCompanyFeatures();
  const supplier = isSupplierDocument(docType);
  const plain = !orderId && !fromDeal && !fromId && !copyId && !supplier;
  if (supplier) {
    back = {
      href: listQuery
        ? listHref(listQuery)
        : `/expenses?type=${docType === "purchase_order" ? "purchase-order" : "payment-notice"}`,
      label: "経費・支払",
    };
  }

  if (fromDeal && deal) back = { href: deal.prefix + deal.value, label: "案件の収支" };
  return (
    <>
      <PageHeader
        title={
          initial.advance ? "前受金の請求書の作成" : `${INVOICE_DOC_TYPE_LABELS[docType]}の作成`
        }
        back={fromDeal ? back : (origin?.back ?? back)}
      />
      {plain ? (
        <DocTypeSwitch current={initial.advance ? "advance" : docType} list={listQuery} />
      ) : null}
      {billingLimit !== null && fromId ? (
        <form
          action="/invoices/new"
          method="get"
          className="mb-4 flex flex-wrap items-end gap-2 rounded-lg border border-border p-3"
        >
          <input type="hidden" name="from" value={fromId} />
          <input type="hidden" name="type" value={docType} />
          <input type="hidden" name="list" value={listQuery} />
          {origin ? <input type="hidden" name="actionReturn" value={origin.back.href} /> : null}
          <label className="grid gap-1 text-sm">
            請求する額
            <select name="mode" className="control" defaultValue={param(query.mode) || "all"}>
              <option value="all">残りの全額</option>
              <option value="amount">金額（税込）</option>
              <option value="percent">元の書類に対する割合（%）</option>
            </select>
          </label>
          <label className="grid gap-1 text-sm">
            金額または割合
            <input
              name="billing"
              className="control max-w-40"
              inputMode="numeric"
              defaultValue={param(query.billing) ?? ""}
            />
          </label>
          <button
            type="submit"
            className="rounded-lg border border-border px-3 py-2 text-sm font-bold"
          >
            明細に反映する
          </button>
          <p className="basis-full text-sm" role={billingError ? "alert" : undefined}>
            {billingError ?? `請求できる残り ${formatAmountDisplay(billingLimit)} 円`}
          </p>
        </form>
      ) : null}
      {!billingError ? (
        <InvoiceForm
          key={`${initial.advance}-${fromDeal ? deal?.value : ""}-${docType}-${fromId ?? ""}-${copyId ?? ""}-${param(query.mode)}-${param(query.billing)}`}
          deal={deal}
          copiedFrom={
            docType !== "payment_notice" && (docType !== "delivery" || !!initial.dealOrderId)
              ? (copyId ?? undefined)
              : undefined
          }
          mode={{ kind: "new" }}
          docType={docType}
          options={options}
          showSegments={showSegments}
          initial={initial}
          sourceNote={sourceNote}
          listQuery={listQuery}
          completedHref={origin?.completed}
        />
      ) : null}
    </>
  );
}
