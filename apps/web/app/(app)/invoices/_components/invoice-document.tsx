import type { InvoiceBankAccount, InvoiceRateRow } from "@niho-finance/db";
import {
  BANK_ACCOUNT_TYPE_LABELS,
  cardPaymentNote,
  CARD_URL_PREVIEW,
  invoicePaymentInstructions,
  formatYen,
  INVOICE_DOC_TYPE_LABELS,
  INVOICE_DUE_DATE_LABELS,
  invoiceNumberLabel,
  formatUnitPrice,
  invoiceDueNow,
} from "@niho-finance/ledger";
import Image from "next/image";
import type { ReactNode } from "react";
import { formatDate } from "@/lib/format";
import type { InvoicePdfData } from "@/lib/pdf/invoice";
import { recipientAddressee } from "@/lib/recipient-addressee";

const PAYMENT_METHOD_LABELS = {
  bank_transfer: "銀行振込",
  direct_debit: "口座振替",
  card: "カード",
  cash: "現金",
} as const;

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted">{label}</dt>
      <dd className="num min-w-0 break-words">{children}</dd>
    </>
  );
}

/** One rate of the totals (18 §9.2): 適格 with the tax per rate, 区分記載 with the tax-inclusive amount. */
function RateLine({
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
      <div className="flex items-baseline justify-between gap-4">
        <span>{rate.label}</span>
        <span className="num">{formatYen(rate.amountInclusive)} 円</span>
      </div>
    );
  }
  if (qualified) {
    const inclusive = pricesIncludeTax;
    return (
      <div className="flex flex-wrap items-baseline justify-between gap-x-4">
        <span>
          {rate.label} 対象{inclusive ? "（税込）" : ""}
        </span>
        <span className="num">
          {formatYen(inclusive ? rate.amountInclusive : rate.amountExclusive)} 円
          <span className="ml-3 text-muted">消費税 {formatYen(rate.taxAmount)} 円</span>
        </span>
      </div>
    );
  }
  return (
    <div className="flex flex-col">
      <div className="flex items-baseline justify-between gap-4">
        <span>{rate.label} 対象（税込）</span>
        <span className="num">{formatYen(rate.amountInclusive)} 円</span>
      </div>
      <span className="num self-end text-[12px] text-muted">
        うち消費税相当額 {formatYen(rate.taxAmount)} 円
      </span>
    </div>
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
    <section aria-label="振込先" className="text-[13px]">
      <h3 className="mb-1 text-[12px] font-bold text-muted">{legacy ? "振込先" : "お振込先"}</h3>
      {first.length > 0 ? <p className="num">{first.join(" ")}</p> : null}
      {account.accountHolder ? <p>口座名義 {account.accountHolder}</p> : null}
      {account.note ? <p className="text-muted">{account.note}</p> : null}
    </section>
  );
}

/**
 * The document as it is issued (18 §9.2), standing in for the PDF until it exists: the recipient,
 * the issuer (the copy once issued, the current settings for a draft), the lines, the totals per
 * rate as stored, the 振込先 and the note. Paper-like: white, thin rules, room around.
 */
export function InvoiceDocument({
  detail,
  compact = false,
}: {
  detail: InvoicePdfData;
  compact?: boolean;
}) {
  const typeLabel = INVOICE_DOC_TYPE_LABELS[detail.docType];
  const dueLabel = INVOICE_DUE_DATE_LABELS[detail.docType];
  const rateLabels = new Map<string, string>(
    detail.rates.map((rate) => [rate.taxCategoryCode, rate.label]),
  );
  const { advance } = detail;
  const dated = !advance && detail.lines.some((line) => line.date !== null);
  // Two PC templates: with or without the 日付 column (only when a line has its own date).
  const lineGrid = advance
    ? "md:grid-cols-[minmax(0,1fr)_104px]"
    : dated
      ? "md:grid-cols-[76px_minmax(0,1fr)_64px_52px_96px_76px_104px]"
      : "md:grid-cols-[minmax(0,1fr)_64px_52px_96px_76px_104px]";
  const applied = detail.advances ?? [];
  const { issuer, recipient } = detail;
  const methods = invoicePaymentInstructions(detail);
  const addressee = recipientAddressee(
    recipient.name,
    recipient.contactName,
    "御中",
    recipient.honorific,
  );
  // A 前受金の請求書 shows the content and the amount only (18 §20.3).
  const desktopCell = compact || advance ? "hidden" : "hidden md:block";
  const mobileCell = advance ? "hidden" : compact ? "" : "md:hidden";

  return (
    <article
      id="invoice-document"
      aria-label={`${typeLabel}の内容`}
      className={`min-w-0 rounded-card border border-border bg-surface px-4 py-6 text-[14px] ${compact ? "" : "md:px-10 md:py-9"}`}
    >
      {detail.issuer.logoImage ? (
        <Image
          unoptimized
          src={detail.issuer.logoImage}
          alt="発行者のロゴ"
          width={108}
          height={54}
          className="mb-2 h-12 w-28 object-contain object-left"
        />
      ) : null}

      {detail.status === "draft" ? (
        <p className="mb-3 text-center text-[12px] font-bold text-muted">下書き</p>
      ) : null}
      <h2 className="text-center text-[22px] font-extrabold tracking-[0.3em]">{typeLabel}</h2>

      <div
        className={`mt-6 flex flex-col gap-6 ${compact ? "" : "md:flex-row md:items-start md:justify-between"}`}
      >
        <div className={compact ? "min-w-0" : "min-w-0 md:max-w-[52%]"}>
          <p className="border-b border-text pb-1 text-[17px] font-bold break-words">
            {addressee.name || "宛名未入力"}
          </p>
          {addressee.contactLine ? (
            <p className="mt-1 text-[13px] break-words">{addressee.contactLine}</p>
          ) : null}
          {recipient.address ? (
            <p className="mt-1 text-[13px] break-words text-muted">{recipient.address}</p>
          ) : null}
          {detail.title ? (
            <p className="mt-4 break-words">
              <span className="mr-2 text-[12px] text-muted">件名</span>
              {detail.title}
            </p>
          ) : null}
          {advance ? <p className="mt-1 font-bold">前受金</p> : null}
        </div>
        <div
          className={`flex min-w-0 flex-col gap-4 ${compact ? "" : "md:max-w-[44%] md:items-end md:text-right"}`}
        >
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-0.5 text-[13px] md:text-left">
            <Row label="番号">{invoiceNumberLabel(detail.number)}</Row>
            <Row label="発行日">{formatDate(detail.issueDate)}</Row>
            {dueLabel ? <Row label={dueLabel}>{formatDate(detail.dueDate)}</Row> : null}
            {detail.docType === "delivery" && detail.deliveryDate ? (
              <Row label="納品日">{formatDate(detail.deliveryDate)}</Row>
            ) : null}
            {detail.docType === "quote" && detail.deliveryDeadline ? (
              <Row label="納品期限">{formatDate(detail.deliveryDeadline)}</Row>
            ) : null}
            {detail.docType === "quote" && detail.deliveryPlace ? (
              <Row label="納品場所">{detail.deliveryPlace}</Row>
            ) : null}
            {detail.supplierDetails?.kind === "order" ? (
              <>
                {detail.supplierDetails.deliveryDeadline ? (
                  <Row label="納品期限">{formatDate(detail.supplierDetails.deliveryDeadline)}</Row>
                ) : null}
                {detail.supplierDetails.deliveryPlace ? (
                  <Row label="納品場所">{detail.supplierDetails.deliveryPlace}</Row>
                ) : null}
              </>
            ) : null}
            {detail.supplierDetails?.kind === "notice" &&
            BigInt(detail.supplierDetails.withheld) > 0n ? (
              <>
                <Row label="源泉徴収税額">
                  {formatYen(BigInt(detail.supplierDetails.withheld))} 円
                </Row>
                <Row label="差引支払額">
                  {formatYen(detail.total - BigInt(detail.supplierDetails.withheld))} 円
                </Row>
              </>
            ) : null}
          </dl>
          <div className="text-[13px]">
            <p className="text-[15px] font-bold break-words">{issuer.name ?? "（商号が未設定）"}</p>
            {issuer.address ? <p className="break-words">{issuer.address}</p> : null}
            {issuer.buildingName ? <p className="break-words">{issuer.buildingName}</p> : null}
            {issuer.representative ? <p>{issuer.representative}</p> : null}
            {issuer.contactName ? <p>担当 {issuer.contactName}</p> : null}
            {!advance && issuer.qualified && issuer.invoiceRegistrationNumber ? (
              <p className="num">登録番号 {issuer.invoiceRegistrationNumber}</p>
            ) : null}
            {issuer.sealImage ? (
              <Image
                src={issuer.sealImage}
                width={68}
                height={68}
                unoptimized
                alt="発行者の印影"
                className={`mt-2 size-[68px] object-contain ${compact ? "" : "md:ml-auto"}`}
              />
            ) : null}
          </div>
        </div>
      </div>

      <div role="table" aria-label="明細" className="mt-7 border-t border-text">
        {!compact ? (
          <div
            role="row"
            className={`hidden border-b border-border py-2 text-[11px] font-bold text-muted md:grid md:gap-x-3 ${lineGrid}`}
          >
            {dated ? <span role="columnheader">日付</span> : null}
            <span role="columnheader">{advance ? "内容" : "品名"}</span>
            {advance ? null : (
              <>
                <span role="columnheader" className="text-right">
                  数量
                </span>
                <span role="columnheader">単位</span>
                <span role="columnheader" className="text-right">
                  単価（円）
                </span>
                <span role="columnheader">税率</span>
              </>
            )}
            <span role="columnheader" className="text-right">
              金額（円）
            </span>
          </div>
        ) : null}
        {detail.lines.map((line, index) => (
          <div
            key={index}
            role="row"
            className={`grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-0.5 border-b border-border py-2 ${compact ? "" : `md:items-center ${lineGrid}`}`}
          >
            {dated ? (
              <span role="cell" className={`num text-[13px] ${desktopCell}`}>
                {line.date ? formatDate(line.date) : ""}
              </span>
            ) : null}
            {line.kind === "text" ? (
              <span
                role="cell"
                className={`col-span-2 min-w-0 break-words ${compact ? "" : "md:col-span-6"}`}
              >
                {line.name}
                {line.date ? (
                  <span className={`num ml-2 text-[12px] text-muted ${mobileCell}`}>
                    {formatDate(line.date)}
                  </span>
                ) : null}
              </span>
            ) : (
              <>
                <span
                  role="cell"
                  className={`min-w-0 break-words ${advance ? "" : compact ? "col-span-2" : "col-span-2 md:col-span-1"}`}
                >
                  {line.name}
                  {line.reduced ? <span aria-label="軽減税率対象"> ※</span> : null}
                  {line.date ? (
                    <span className={`num ml-2 text-[12px] text-muted ${mobileCell}`}>
                      {formatDate(line.date)}
                    </span>
                  ) : null}
                </span>
                <span role="cell" className={`num text-right ${desktopCell}`}>
                  {line.quantity}
                </span>
                <span role="cell" className={desktopCell}>
                  {line.unit ?? ""}
                </span>
                <span role="cell" className={`num text-right ${desktopCell}`}>
                  {formatUnitPrice(line.unitPrice)}
                </span>
                <span role="cell" className={`text-[13px] ${desktopCell}`}>
                  {rateLabels.get(line.taxCategoryCode) ?? "—"}
                </span>
                <span role="cell" className={`num text-[13px] text-muted ${mobileCell}`}>
                  {line.quantity}
                  {line.unit ?? ""} × {formatUnitPrice(line.unitPrice)} 円 ·{" "}
                  {rateLabels.get(line.taxCategoryCode) ?? "—"}
                </span>
                <span role="cell" className="num text-right">
                  {formatYen(line.amount)}
                </span>
              </>
            )}
          </div>
        ))}
      </div>
      {advance ? (
        <p className="mt-2 text-[12px] text-muted">消費税の内訳は、納品後の請求書に記載します</p>
      ) : null}
      {detail.hasReducedRate ? (
        <p className="mt-2 text-[12px] text-muted">※ は軽減税率の対象です</p>
      ) : null}

      <div className="mt-5 flex flex-col gap-1.5 md:ml-auto md:w-[min(420px,100%)]">
        {detail.rates.map((rate) => (
          <RateLine
            key={rate.taxCategoryCode}
            rate={rate}
            qualified={detail.qualified}
            pricesIncludeTax={detail.pricesIncludeTax}
          />
        ))}
        <div className="mt-1 flex items-baseline justify-between gap-4 border-t border-text pt-2">
          <span className="font-bold">合計</span>
          <span className="num text-[24px] font-extrabold">{formatYen(detail.total)} 円</span>
        </div>
        {applied.length > 0 ? (
          <>
            {applied.map((item) => (
              <div key={item.invoiceId} className="flex flex-wrap justify-between gap-x-4">
                <span>
                  前受金 <span className="num whitespace-nowrap">{item.number}</span>
                </span>
                <span className="num ml-auto whitespace-nowrap">
                  −{formatYen(BigInt(item.amount))} 円
                </span>
              </div>
            ))}
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 border-t border-border pt-1.5 font-bold">
              <span>今回の請求額</span>
              <span className="num ml-auto text-[18px] whitespace-nowrap">
                {formatYen(
                  invoiceDueNow(
                    detail.total,
                    applied.map((item) => ({ amount: BigInt(item.amount) })),
                  ),
                )}{" "}
                円
              </span>
            </div>
          </>
        ) : null}
      </div>

      {methods.bank && issuer.bankAccount ? (
        <div className="mt-6">
          <BankAccount account={issuer.bankAccount} legacy={methods.legacy} />
        </div>
      ) : null}
      {methods.card ? (
        <section className="mt-6 text-[13px] [overflow-wrap:anywhere]">
          <h3>カードでのお支払い</h3>
          {detail.cardPaymentUrl ? (
            <a className="inline-block min-h-11 max-w-full" href={detail.cardPaymentUrl}>
              {detail.cardPaymentUrl}
            </a>
          ) : detail.status === "draft" ? (
            CARD_URL_PREVIEW
          ) : null}
          <p>{cardPaymentNote(detail.advances)}</p>
        </section>
      ) : null}
      {methods.directDebit ? <p className="mt-4 text-[13px]">お支払方法: 口座振替</p> : null}
      {methods.legacy && detail.paymentMethod ? (
        <p className="mt-4 text-[13px]">
          お支払方法: {PAYMENT_METHOD_LABELS[detail.paymentMethod]}
        </p>
      ) : null}
      {detail.note ? (
        <section aria-label="備考" className="mt-6 text-[13px]">
          <h3 className="mb-1 text-[12px] font-bold text-muted">備考</h3>
          <p className="break-words whitespace-pre-wrap">{detail.note}</p>
        </section>
      ) : null}
    </article>
  );
}
