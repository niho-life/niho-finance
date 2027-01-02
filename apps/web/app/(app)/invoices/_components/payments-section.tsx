import { BooksLink } from "@/components/app-shell/books-context";
import type { InvoiceDetail } from "@niho-finance/db";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { entryNo, formatDate, formatYenDisplay } from "@/lib/format";
import { AdvanceControl, type AdvanceControlModel } from "./advance-control";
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
  settlement,
}: {
  detail: InvoiceDetail;
  books: boolean;
  candidates?: number;
  /** 前受金の充当 or 返金, when one can be made (18 §20.4, §20.5). */
  settlement?: AdvanceControlModel | null;
}) {
  const columns = books ? COLUMNS : { ...COLUMNS, columns: COLUMNS.columns.replace("84px ", "") };
  const balance = detail.balance ?? 0n;
  const cancellable = detail.status !== "void" && detail.actions.canCancelPayment;
  // A 充当 printed on the invoice goes with the invoice; a 返金 never holds a receipt (18 §20.4, §20.5).
  const canCancel = (payment: InvoiceDetail["payments"][number]) =>
    !payment.printed && (cancellable || (payment.kind === "refund" && detail.status !== "void"));
  const inForce = detail.payments.some((payment) => !payment.cancelled && !payment.printed);
  const withAdvance = detail.payments.some((payment) => payment.kind === "advance");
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
        {detail.advance ? (
          <p className="text-[13px] text-muted">
            前受金の残り{" "}
            <span className="num text-[16px] font-extrabold whitespace-nowrap text-text">
              {formatYenDisplay(detail.advanceRemaining ?? 0n)}
            </span>{" "}
            円
          </p>
        ) : null}
        {settlement ? (
          <div className="ml-auto self-center">
            <AdvanceControl model={settlement} />
          </div>
        ) : null}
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
            <Th>{withAdvance ? "口座・前受金" : "口座"}</Th>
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
                  {payment.kind === "advance"
                    ? "充当"
                    : payment.kind === "refund"
                      ? "返金"
                      : payment.walletTransactionId
                        ? "明細から"
                        : "手入力"}
                </span>
                {payment.memo ? (
                  <span className="block text-[12px] break-words text-muted">{payment.memo}</span>
                ) : null}
                {payment.applicationDate ? (
                  <span className="block text-[12px] text-muted">
                    前受金 · {formatDate(payment.applicationDate)} に売掛金へ充当
                  </span>
                ) : null}
              </Td>
              <Td sm="hide" className={payment.kind === "advance" ? "break-words" : "truncate"}>
                {payment.walletName}
              </Td>
              <Td sm="hide" align="right">
                {payment.kind ? "—" : formatYenDisplay(payment.amount)}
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
                {payment.kind === "refund" ? "−" : ""}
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
                className={`text-[13px] ${payment.cancelled || !canCancel(payment) ? "hidden md:block" : ""}`}
              >
                {payment.cancelled ? (
                  <>取消済み（{payment.cancelReason ?? "—"}）</>
                ) : canCancel(payment) ? (
                  <CancelPaymentButton
                    invoiceId={detail.id}
                    paymentId={payment.id}
                    entryNoValue={books ? (payment.journalEntry?.no ?? null) : null}
                    kind={payment.kind}
                    balanceAfter={formatYenDisplay(
                      (payment.kind === "refund" ? (detail.advanceRemaining ?? 0n) : balance) +
                        payment.applied,
                    )}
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
