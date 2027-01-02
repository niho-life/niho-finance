import { BooksLink } from "@/components/app-shell/books-context";
import type { InvoiceDetail } from "@niho-finance/db";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { entryNo, formatDate, formatYenDisplay } from "@/lib/format";
import { CancelPaymentButton } from "./payment-controls";

const COLUMNS = {
  columns: "88px minmax(0,1fr) 104px 88px 104px 84px minmax(88px,0.8fr)",
  mobileColumns: "minmax(0,1fr) auto",
};

/**
 * 入金 of an invoice (18 §9.4): the balance, then each payment (日付 ・ 口座 ・ 入金額 ・ 手数料 ・
 * 充当額 ・ 仕訳 No. ・ 取消). A cancelled payment stays, muted, with its reason. While a receipt is
 * in force no payment is cancelled (18 §15.1): the reason is said instead of 取消.
 */
export function PaymentsSection({
  detail,
  books,
  candidates,
}: {
  detail: InvoiceDetail;
  books: boolean;
  candidates?: number;
}) {
  const columns = books ? COLUMNS : { ...COLUMNS, columns: COLUMNS.columns.replace("84px ", "") };
  const balance = detail.balance ?? 0n;
  const cancellable = detail.status !== "void" && detail.actions.canCancelPayment;
  const inForce = detail.payments.some((payment) => !payment.cancelled);
  const cancelBlocked =
    detail.status !== "void" && inForce ? detail.actions.blocked.cancelPayment : null;
  return (
    <section aria-labelledby="invoice-payments" className="mt-8">
      <div className="mb-3 flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <h2 id="invoice-payments" className="text-[15px] font-extrabold">
          入金
        </h2>
        {books && candidates !== undefined && (
          <p className="text-sm text-muted">未処理の入金の候補 {candidates} 件</p>
        )}
        <p className="text-[13px] text-muted">
          残高{" "}
          <span className="num text-[24px] font-extrabold text-text">
            {formatYenDisplay(balance)}
          </span>{" "}
          円
        </p>
      </div>
      {cancelBlocked ? (
        <p className="mb-2 rounded-lg bg-surface-2 px-3.5 py-2.5 text-[13px]">{cancelBlocked}</p>
      ) : null}
      {detail.payments.length === 0 ? (
        <p className="text-[13px] text-muted">入金の記録はありません</p>
      ) : (
        <Table label="入金" minWidth={books ? 720 : 636}>
          <TableHead {...columns}>
            <Th>日付</Th>
            <Th>口座</Th>
            <Th align="right">入金額（円）</Th>
            <Th align="right">手数料（円）</Th>
            <Th align="right">充当額（円）</Th>
            {books && <Th>仕訳</Th>}
            <Th>操作</Th>
          </TableHead>
          {detail.payments.map((payment) => (
            <TableRow key={payment.id} {...columns} muted={payment.cancelled}>
              <Td sm="full">
                <span className="num">{formatDate(payment.paidOn)}</span>
                <span className="ml-2 md:hidden">{payment.walletName}</span>
                <span className="ml-2 text-[12px] text-muted">
                  {payment.walletTransactionId ? "明細から" : "手入力"}
                </span>
                {payment.applicationDate ? (
                  <span className="block text-[12px] text-muted">
                    前受金 · {formatDate(payment.applicationDate)} に売掛金へ充当
                  </span>
                ) : null}
              </Td>
              <Td sm="hide" className="truncate">
                {payment.walletName}
              </Td>
              <Td sm="hide" align="right">
                {formatYenDisplay(payment.amount)}
              </Td>
              <Td sm="hide" align="right">
                {payment.fee === 0n ? "—" : formatYenDisplay(payment.fee)}
              </Td>
              {(books || payment.fee > 0n || payment.cancelled) && (
                <span role="cell" className="min-w-0 text-[12px] md:hidden">
                  {payment.journalEntry ? (
                    <BooksLink
                      href={`/entries/${payment.journalEntry.id}`}
                      className="font-bold underline underline-offset-4"
                    >
                      {entryNo(payment.journalEntry.no)}
                    </BooksLink>
                  ) : null}
                  {payment.fee > 0n ? (
                    <span className="ml-2 text-muted">手数料 {formatYenDisplay(payment.fee)}</span>
                  ) : null}
                  {payment.cancelled ? (
                    <span className="block text-muted">
                      取消済み（{payment.cancelReason ?? "—"}）
                    </span>
                  ) : null}
                </span>
              )}
              <Td align="right" className="font-bold">
                {formatYenDisplay(payment.applied)}
              </Td>
              {books && (
                <Td sm="hide" className="text-[13px]">
                  {payment.journalEntry ? (
                    <BooksLink
                      href={`/entries/${payment.journalEntry.id}`}
                      className="font-bold underline underline-offset-4"
                    >
                      {entryNo(payment.journalEntry.no)}
                    </BooksLink>
                  ) : (
                    "—"
                  )}
                </Td>
              )}
              <Td
                sm="full"
                className={`text-[13px] ${payment.cancelled || !cancellable ? "hidden md:block" : ""}`}
              >
                {payment.cancelled ? (
                  <>取消済み（{payment.cancelReason ?? "—"}）</>
                ) : cancellable ? (
                  <CancelPaymentButton
                    invoiceId={detail.id}
                    paymentId={payment.id}
                    entryNoValue={books ? (payment.journalEntry?.no ?? null) : null}
                    balanceAfter={formatYenDisplay(balance + payment.applied)}
                  />
                ) : null}
              </Td>
            </TableRow>
          ))}
        </Table>
      )}
      {detail.cardAdjustments?.map((line) => (
        <div
          key={line.id}
          className="flex flex-wrap items-center gap-3 border-t border-border py-3 text-sm"
        >
          <span className="num">{formatDate(line.date)}</span>
          <span>{line.label}</span>
          <span className="num ml-auto">{formatYenDisplay(line.amount)}</span>
        </div>
      ))}
    </section>
  );
}
