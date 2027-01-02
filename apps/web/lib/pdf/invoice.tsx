import type { InvoiceBankAccount, InvoiceDetail, InvoiceRateRow } from "@niho-finance/db";
import {
  DEFAULT_BRAND_NAME,
  BANK_ACCOUNT_TYPE_LABELS,
  cardPaymentNote,
  CARD_URL_PREVIEW,
  invoicePaymentInstructions,
  dateParts,
  displayDate,
  formatYen,
  INVOICE_DOC_TYPE_LABELS,
  INVOICE_DUE_DATE_LABELS,
  invoiceNumberLabel,
  invoiceDueNow,
  type CalendarDate,
  type InvoiceDocType,
  formatUnitPrice,
} from "@niho-finance/ledger";
import { Document, Image, Link, Page, Text, View } from "@react-pdf/renderer";
import { createElement, type ReactNode } from "react";
import { recipientAddressee } from "../recipient-addressee";
import { japaneseLineBreaks } from "./font";
import { renderPdf } from "./render";
import { PDF_COLORS, pdfStyles } from "./styles";
import { PdfCell, PdfRow, PdfTable } from "./table";

/**
 * 見積書・納品書・請求書の PDF (18-invoicing §9.2, §11) on the PDF base of S7 (Noto Sans JP,
 * `PdfTable`). Drawn from what the document stores: the copies of the issuer and the recipient once
 * issued and the totals per rate as saved (never recomputed). A 適格請求書 carries the registration
 * number and the tax per rate. A 区分記載請求書 carries the tax-inclusive amount per rate (the tax
 * only as 「うち消費税相当額」).
 */
export type InvoicePdfData = Pick<
  InvoiceDetail,
  | "docType"
  | "advance"
  | "advances"
  | "number"
  | "status"
  | "title"
  | "issueDate"
  | "dueDate"
  | "pricesIncludeTax"
  | "note"
  | "paymentMethod"
  | "paymentMethods"
  | "cardPaymentUrl"
  | "cardPaymentSkipped"
  | "issuer"
  | "recipient"
  | "qualified"
  | "lines"
  | "rates"
  | "hasReducedRate"
  | "total"
  | "voidReason"
> & {
  supplierDetails?: InvoiceDetail["supplierDetails"];
  deliveryDate?: CalendarDate | null;
  deliveryDeadline?: CalendarDate | null;
  deliveryPlace?: string | null;
};

/** Keep internal fields such as `internalMemo` out of every customer-facing PDF payload. */
export function toInvoicePdfData(detail: InvoiceDetail): InvoicePdfData {
  return {
    docType: detail.docType,
    advance: detail.advance,
    advances: detail.advances,
    number: detail.number,
    status: detail.status,
    title: detail.title,
    issueDate: detail.issueDate,
    dueDate: detail.dueDate,
    pricesIncludeTax: detail.pricesIncludeTax,
    note: detail.note,
    paymentMethod: detail.paymentMethod,
    paymentMethods: detail.paymentMethods,
    cardPaymentUrl: detail.cardPaymentUrl,
    cardPaymentSkipped: detail.cardPaymentSkipped,
    supplierDetails: detail.supplierDetails,
    deliveryDate: detail.deliveryDate,
    deliveryDeadline: detail.deliveryDeadline,
    deliveryPlace: detail.deliveryPlace,
    issuer: detail.issuer,
    recipient: detail.recipient,
    qualified: detail.qualified,
    lines: detail.lines,
    rates: detail.rates,
    hasReducedRate: detail.hasReducedRate,
    total: detail.total,
    voidReason: detail.voidReason,
  };
}

const PAYMENT_METHOD_LABELS = {
  bank_transfer: "銀行振込",
  direct_debit: "口座振替",
  card: "カード",
  cash: "現金",
} as const;

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function addresseeLineBreaks(word: string): string[] {
  return japaneseLineBreaks(word).flatMap((part) => {
    // Long unbroken names need extra break opportunities within the narrow address column.
    if (part.length <= 20) return [part];
    const breaks: string[] = [];
    for (const { segment } of graphemes.segment(part)) {
      if (breaks.length > 0) breaks.push("");
      breaks.push(segment);
    }
    return breaks;
  });
}

export function PdfAddressee({
  recipient,
  organizationHonorific,
}: {
  recipient: {
    name: string;
    contactName: string | null;
    honorific?: "company" | "individual" | "none";
  };
  organizationHonorific: "御中" | "様";
}) {
  const addressee = recipientAddressee(
    recipient.name,
    recipient.contactName,
    organizationHonorific,
    recipient.honorific,
  );
  return (
    <>
      <Text
        hyphenationCallback={addresseeLineBreaks}
        style={{
          fontSize: 13,
          fontWeight: 700,
          borderBottomWidth: 0.75,
          borderBottomColor: PDF_COLORS.text,
          paddingBottom: 3,
        }}
      >
        {addressee.name}
      </Text>
      {addressee.contactLine ? (
        <Text hyphenationCallback={addresseeLineBreaks} style={{ marginTop: 3 }}>
          {addressee.contactLine}
        </Text>
      ) : null}
    </>
  );
}

export function PdfIssuerLogo({ source }: { source: string }) {
  return (
    <Image
      src={source}
      style={{
        width: "30mm",
        height: "15mm",
        marginBottom: 6,
        objectFit: "contain",
        objectPosition: "left center",
        alignSelf: "flex-start",
      }}
    />
  );
}

export function PdfIssuerSeal({ source }: { source: string }) {
  return (
    <Image
      src={source}
      style={{
        width: "18mm",
        height: "18mm",
        marginTop: 6,
        objectFit: "contain",
        objectPosition: "right top",
      }}
    />
  );
}

/** The amount the top of the document leads with. */
const TOTAL_LABELS: Readonly<Record<InvoiceDocType, string>> = {
  invoice: "ご請求金額",
  quote: "お見積金額",
  delivery: "合計金額",
  purchase_order: "発注金額",
  payment_notice: "支払額",
};

const LEAD_LINES: Readonly<Record<InvoiceDocType, string>> = {
  invoice: "下記のとおりご請求申し上げます。",
  quote: "下記のとおりお見積り申し上げます。",
  delivery: "下記のとおり納品いたしました。",
  purchase_order: "次のとおり発注します",
  payment_notice: "次のとおりお支払いを予定しています",
};

const QUANTITY_WIDTH = 64;
const PRICE_WIDTH = 72;
const RATE_WIDTH = 68;
const AMOUNT_WIDTH = 78;
const DATE_WIDTH = 54;

/**
 * `2026年12月15日`: the date style of the documents customers receive, the same as the NIHO app's
 * receipts (`formatReceiptJapaneseDate`). Line dates stay compact (`2026/12/01`).
 */
export function japaneseDate(date: CalendarDate): string {
  const { year, month, day } = dateParts(date);
  return `${year}年${month}月${day}日`;
}

function Small({ children, muted = false }: { children: ReactNode; muted?: boolean }) {
  return <Text style={[pdfStyles.small, muted ? pdfStyles.muted : {}]}>{children}</Text>;
}

function MetaRow({ label, value }: { label: string; value: string }) {
  return (
    <View style={{ flexDirection: "row", justifyContent: "flex-end", marginBottom: 1 }}>
      <Text style={[pdfStyles.muted, { width: 56, textAlign: "right", marginRight: 8 }]}>
        {label}
      </Text>
      <Text style={{ minWidth: 92 }}>{value}</Text>
    </View>
  );
}

/**
 * One rate of the totals: 適格 with its tax, 区分記載 tax-inclusive with the tax as a note. The
 * receipt (`receipt.tsx`) draws its breakdown with it too.
 */
export function RateRows({
  rate,
  qualified,
  pricesIncludeTax,
}: {
  rate: InvoiceRateRow;
  qualified: boolean;
  pricesIncludeTax: boolean;
}) {
  if (!rate.taxable) {
    return (
      <PdfRow>
        <PdfCell flex={1}>{rate.label}</PdfCell>
        <PdfCell width={AMOUNT_WIDTH + 20} align="right">
          {formatYen(rate.amountInclusive)} 円
        </PdfCell>
      </PdfRow>
    );
  }
  if (qualified) {
    return (
      <>
        <PdfRow>
          <PdfCell flex={1}>
            {rate.label} 対象{pricesIncludeTax ? "（税込）" : ""}
          </PdfCell>
          <PdfCell width={AMOUNT_WIDTH + 20} align="right">
            {formatYen(pricesIncludeTax ? rate.amountInclusive : rate.amountExclusive)} 円
          </PdfCell>
        </PdfRow>
        <PdfRow>
          <PdfCell flex={1}>{rate.label} 消費税</PdfCell>
          <PdfCell width={AMOUNT_WIDTH + 20} align="right">
            {formatYen(rate.taxAmount)} 円
          </PdfCell>
        </PdfRow>
      </>
    );
  }
  return (
    <PdfRow>
      <View style={{ flexGrow: 1, flexBasis: 0, paddingHorizontal: 4 }}>
        <Text>{rate.label} 対象（税込）</Text>
      </View>
      <View style={{ width: AMOUNT_WIDTH + 60, flexShrink: 0, paddingHorizontal: 4 }}>
        <Text style={{ textAlign: "right" }}>{formatYen(rate.amountInclusive)} 円</Text>
        <Text style={[pdfStyles.small, pdfStyles.muted, { textAlign: "right" }]}>
          うち消費税相当額 {formatYen(rate.taxAmount)} 円
        </Text>
      </View>
    </PdfRow>
  );
}

function BankAccount({ account, legacy }: { account: InvoiceBankAccount; legacy: boolean }) {
  const first = [
    account.bankName,
    account.branchName,
    account.accountType ? BANK_ACCOUNT_TYPE_LABELS[account.accountType] : null,
    account.accountNumber,
  ].filter(Boolean);
  return (
    <View wrap={false} style={{ marginTop: 10 }}>
      <Text style={pdfStyles.heading}>{legacy ? "振込先" : "お振込先"}</Text>
      {first.length > 0 ? <Text>{first.join(" ")}</Text> : null}
      {account.accountHolder ? <Text>口座名義 {account.accountHolder}</Text> : null}
      {account.note ? <Small muted>{account.note}</Small> : null}
    </View>
  );
}

/** The state that is not the document's own (a draft, a void one) said at the top. */
function StateNotice({ invoice }: { invoice: InvoicePdfData }) {
  let text: string | null = null;
  if (invoice.status === "draft") text = "下書き（発行前のため番号はありません）";
  if (invoice.status === "void") {
    text = `この書類は無効です${invoice.voidReason ? `（理由: ${invoice.voidReason}）` : ""}`;
  }
  if (!text) return null;
  return (
    <View
      style={{
        borderWidth: 0.75,
        borderColor: PDF_COLORS.warn,
        color: PDF_COLORS.warn,
        paddingVertical: 4,
        paddingHorizontal: 8,
        marginBottom: 10,
      }}
    >
      <Text>{text}</Text>
    </View>
  );
}

export function InvoicePdf({ invoice }: { invoice: InvoicePdfData }) {
  const typeLabel = INVOICE_DOC_TYPE_LABELS[invoice.docType];
  const dueLabel = INVOICE_DUE_DATE_LABELS[invoice.docType];
  const number = invoiceNumberLabel(invoice.number);
  const { issuer, recipient } = invoice;
  const due = invoiceDueNow(
    invoice.total,
    (invoice.advances ?? []).map((a) => ({ amount: BigInt(a.amount) })),
  );
  const dated = !invoice.advance && invoice.lines.some((line) => line.date !== null);
  const methods = invoicePaymentInstructions(invoice);

  return (
    <Document
      title={`${typeLabel} ${number}`}
      author={issuer.name ?? undefined}
      creator={DEFAULT_BRAND_NAME}
      producer={DEFAULT_BRAND_NAME}
      language="ja"
    >
      <Page size="A4" style={pdfStyles.page} wrap>
        <StateNotice invoice={invoice} />
        {invoice.issuer.logoImage ? <PdfIssuerLogo source={invoice.issuer.logoImage} /> : null}
        <Text style={[pdfStyles.title, { fontSize: 18, letterSpacing: 6, marginBottom: 14 }]}>
          {typeLabel}
        </Text>

        <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 24 }}>
          <View style={{ width: "54%" }}>
            <PdfAddressee recipient={recipient} organizationHonorific="御中" />
            {recipient.address ? (
              <View style={{ marginTop: 3 }}>
                <Small muted>{recipient.address}</Small>
              </View>
            ) : null}
            <Text style={{ marginTop: 10 }}>{LEAD_LINES[invoice.docType]}</Text>
            {invoice.title ? (
              <Text style={{ marginTop: 6 }}>
                <Text style={pdfStyles.muted}>件名 </Text>
                {invoice.title}
              </Text>
            ) : null}
            {invoice.advance && <Text>前受金</Text>}
            <View
              style={{
                marginTop: 10,
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "flex-end",
                borderBottomWidth: 1,
                borderBottomColor: PDF_COLORS.text,
                paddingBottom: 3,
              }}
            >
              <Text style={{ fontWeight: 700 }}>{TOTAL_LABELS[invoice.docType]}（税込）</Text>
              <Text style={{ fontSize: 16, fontWeight: 700 }}>¥ {formatYen(due)} -</Text>
            </View>
          </View>

          <View style={{ width: "40%" }}>
            <MetaRow label="番号" value={number} />
            <MetaRow label="発行日" value={japaneseDate(invoice.issueDate)} />
            {dueLabel ? (
              <MetaRow
                label={dueLabel}
                value={invoice.dueDate ? japaneseDate(invoice.dueDate) : "—"}
              />
            ) : null}
            <View style={{ marginTop: 10, alignItems: "flex-end" }} wrap={false}>
              <Text style={{ fontWeight: 700, fontSize: 11 }}>
                {issuer.name ?? "（商号が未設定）"}
              </Text>
              {issuer.address ? <Small>{issuer.address}</Small> : null}
              {issuer.buildingName ? <Small>{issuer.buildingName}</Small> : null}
              {issuer.representative ? <Small>{issuer.representative}</Small> : null}
              {issuer.contactName ? <Small>担当 {issuer.contactName}</Small> : null}
              {!invoice.advance && invoice.qualified && issuer.invoiceRegistrationNumber ? (
                <Text style={{ marginTop: 2 }}>登録番号 {issuer.invoiceRegistrationNumber}</Text>
              ) : null}
              {issuer.sealImage ? <PdfIssuerSeal source={issuer.sealImage} /> : null}
            </View>
          </View>
        </View>

        <View style={{ marginTop: 16 }}>
          <PdfTable>
            <PdfRow variant="header" fixed>
              {dated ? <PdfCell width={DATE_WIDTH}>日付</PdfCell> : null}
              <PdfCell flex={1}>{invoice.advance ? "内容" : "品名"}</PdfCell>
              {!invoice.advance && (
                <>
                  <PdfCell width={QUANTITY_WIDTH} align="right">
                    数量
                  </PdfCell>
                  <PdfCell width={PRICE_WIDTH} align="right">
                    単価（円）
                  </PdfCell>
                  <PdfCell width={RATE_WIDTH} align="right">
                    税率
                  </PdfCell>
                </>
              )}
              <PdfCell width={AMOUNT_WIDTH} align="right">
                金額（円）
              </PdfCell>
            </PdfRow>
            {invoice.lines.map((line, index) => (
              <PdfRow key={index}>
                {dated ? (
                  <PdfCell width={DATE_WIDTH}>{line.date ? displayDate(line.date) : ""}</PdfCell>
                ) : null}
                <PdfCell flex={1}>
                  {line.name}
                  {line.kind === "amount" && line.reduced ? " ※" : ""}
                </PdfCell>
                {line.kind === "amount" ? (
                  <>
                    {!invoice.advance && (
                      <>
                        <PdfCell width={QUANTITY_WIDTH} align="right">
                          {line.unit ? `${line.quantity} ${line.unit}` : line.quantity}
                        </PdfCell>
                        <PdfCell width={PRICE_WIDTH} align="right">
                          {formatUnitPrice(line.unitPrice)}
                        </PdfCell>
                        <PdfCell width={RATE_WIDTH} align="right">
                          {invoice.rates.find(
                            (rate) => rate.taxCategoryCode === line.taxCategoryCode,
                          )?.label ?? ""}
                        </PdfCell>
                      </>
                    )}
                    <PdfCell width={AMOUNT_WIDTH} align="right">
                      {formatYen(line.amount)}
                    </PdfCell>
                  </>
                ) : (
                  <>
                    <PdfCell width={QUANTITY_WIDTH} />
                    <PdfCell width={PRICE_WIDTH} />
                    <PdfCell width={RATE_WIDTH} />
                    <PdfCell width={AMOUNT_WIDTH} />
                  </>
                )}
              </PdfRow>
            ))}
          </PdfTable>
          {invoice.hasReducedRate ? <Small muted>※ は軽減税率の対象です</Small> : null}
          {invoice.advance && <Small>消費税の内訳は、納品後の請求書に記載します</Small>}
          {invoice.advance || !invoice.pricesIncludeTax ? null : (
            <Small muted>単価は税込です</Small>
          )}
        </View>

        <View wrap={false} style={{ marginTop: 10, flexDirection: "row" }}>
          <View style={{ flexGrow: 1 }} />
          <View style={{ width: "50%" }}>
            <PdfTable style={{ marginBottom: 0 }}>
              {!invoice.advance &&
                invoice.rates.map((rate) => (
                  <RateRows
                    key={rate.taxCategoryCode}
                    rate={rate}
                    qualified={invoice.qualified}
                    pricesIncludeTax={invoice.pricesIncludeTax}
                  />
                ))}
              <PdfRow variant="total">
                <PdfCell flex={1}>合計</PdfCell>
                <PdfCell width={AMOUNT_WIDTH + 20} align="right" bold>
                  {formatYen(invoice.total)} 円
                </PdfCell>
              </PdfRow>
              {invoice.advances?.map((a) => (
                <PdfRow key={a.invoiceId}>
                  <PdfCell flex={1}>前受金 {a.number}</PdfCell>
                  <PdfCell width={AMOUNT_WIDTH + 20} align="right">
                    −{formatYen(BigInt(a.amount))} 円
                  </PdfCell>
                </PdfRow>
              ))}
              {invoice.advances?.length ? (
                <PdfRow variant="total">
                  <PdfCell flex={1}>今回の請求額</PdfCell>
                  <PdfCell width={AMOUNT_WIDTH + 20} align="right" bold>
                    {formatYen(due)} 円
                  </PdfCell>
                </PdfRow>
              ) : null}
            </PdfTable>
          </View>
        </View>

        {methods.bank && issuer.bankAccount ? (
          <BankAccount account={issuer.bankAccount} legacy={methods.legacy} />
        ) : null}
        {invoice.docType === "delivery" && invoice.deliveryDate ? (
          <Small>納品日 {japaneseDate(invoice.deliveryDate)}</Small>
        ) : null}
        {invoice.docType === "quote" && (invoice.deliveryDeadline || invoice.deliveryPlace) ? (
          <View>
            {invoice.deliveryDeadline ? (
              <Text>納品期限 {japaneseDate(invoice.deliveryDeadline)}</Text>
            ) : null}
            {invoice.deliveryPlace ? <Text>納品場所 {invoice.deliveryPlace}</Text> : null}
          </View>
        ) : null}
        {invoice.supplierDetails?.kind === "order" ? (
          <View style={{ marginTop: 10 }}>
            {invoice.supplierDetails.deliveryDeadline ? (
              <Text>納品期限 {invoice.supplierDetails.deliveryDeadline}</Text>
            ) : null}
            {invoice.supplierDetails.deliveryPlace ? (
              <Text>納品場所 {invoice.supplierDetails.deliveryPlace}</Text>
            ) : null}
          </View>
        ) : null}
        {invoice.supplierDetails?.kind === "notice" &&
        BigInt(invoice.supplierDetails.withheld) > 0n ? (
          <View style={{ marginTop: 10 }}>
            <Text>源泉徴収税額 {formatYen(BigInt(invoice.supplierDetails.withheld))} 円</Text>
            <Text>
              差引支払額 {formatYen(invoice.total - BigInt(invoice.supplierDetails.withheld))} 円
            </Text>
          </View>
        ) : null}
        {methods.card ? (
          <View wrap={false} style={{ marginTop: 10 }}>
            <Text style={pdfStyles.heading}>カードでのお支払い</Text>
            {invoice.cardPaymentUrl ? (
              <Link src={invoice.cardPaymentUrl}>
                {invoice.cardPaymentUrl.replace(/(.{48})(?=.)/gu, "$1\n")}
              </Link>
            ) : invoice.status === "draft" ? (
              <Text>{CARD_URL_PREVIEW}</Text>
            ) : null}
            <Text>{cardPaymentNote(invoice.advances)}</Text>
          </View>
        ) : null}
        {methods.directDebit ? <Text style={{ marginTop: 10 }}>お支払方法: 口座振替</Text> : null}
        {methods.legacy && invoice.paymentMethod ? (
          <View wrap={false} style={{ marginTop: 10 }}>
            <Text>お支払方法: {PAYMENT_METHOD_LABELS[invoice.paymentMethod]}</Text>
          </View>
        ) : null}
        {invoice.note ? (
          <View wrap={false} style={{ marginTop: 10 }}>
            <Text style={pdfStyles.heading}>備考</Text>
            <Text>{invoice.note}</Text>
          </View>
        ) : null}
      </Page>
    </Document>
  );
}

/** The PDF bytes of a document (fonts registered on the first call). */
export async function renderInvoicePdf(invoice: InvoicePdfData): Promise<Uint8Array> {
  return renderPdf(createElement(InvoicePdf, { invoice }));
}

/** Characters a file name cannot carry on Windows / macOS (the NIHO app's receipts drop the same). */
const FILE_NAME_FORBIDDEN = /[\\/:*?"<>|\r\n]/g;
/** The recipient is shortened so that the whole UTF-8 name stays short (the receipts keep 120 bytes). */
const RECIPIENT_MAX_UTF8_BYTES = 60;

function truncateUtf8(value: string, maxBytes: number): string {
  const encoder = new TextEncoder();
  let bytes = 0;
  let result = "";
  for (const char of value) {
    bytes += encoder.encode(char).byteLength;
    if (bytes > maxBytes) break;
    result += char;
  }
  return result;
}

/** The recipient as a file name carries it: no forbidden characters, no spaces, short. */
export function recipientForFileName(name: string): string {
  return truncateUtf8(
    name.replace(FILE_NAME_FORBIDDEN, "").replace(/\s+/g, ""),
    RECIPIENT_MAX_UTF8_BYTES,
  );
}

/**
 * File names (18 §11): ASCII `INV-2026-0001.pdf` (`invoice-draft.pdf` for a draft) and UTF-8
 * `20261215-<宛名><敬称>_請求書_INV-2026-0001.pdf`, the rule of the NIHO app's receipts
 * (`発行日-宛名様_領収書_拠点名.pdf`) so that a customer's folder sorts our documents by date.
 */
export function invoicePdfFileNames(
  invoice: Pick<InvoicePdfData, "docType" | "number" | "recipient" | "issueDate">,
): {
  fileName: string;
  utf8FileName: string;
} {
  const number = invoiceNumberLabel(invoice.number);
  const ascii = number === invoice.number ? number : `${invoice.docType}-draft`;
  const typeLabel = INVOICE_DOC_TYPE_LABELS[invoice.docType];
  const recipient = recipientForFileName(invoice.recipient.name);
  const honorific =
    invoice.recipient.honorific === "individual"
      ? "様"
      : invoice.recipient.honorific === "none"
        ? ""
        : "御中";
  const date = invoice.issueDate.replaceAll("-", "");
  return {
    fileName: `${ascii}.pdf`,
    utf8FileName: `${date}-${recipient}${honorific}_${typeLabel}_${number}.pdf`,
  };
}
