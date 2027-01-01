import { OwnDetail } from "@/lib/own/detail";
import { BooksLink } from "@/components/app-shell/books-context";
import { actionReturn, withActionReturn } from "@/lib/action-center-view";
import {
  getPayableDetail,
  loadPayableFormOptions,
  loadPayableHistory,
  loadPaymentCandidates,
  todayInJapan,
  type PayableDetail,
} from "@niho-finance/db";
import {
  describePaymentTerms,
  FEE_WITHHOLDING_KINDS,
  PAYABLE_STATE_LABELS,
} from "@niho-finance/ledger";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { ButtonLink } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { db, loadCompanyFeatures } from "@/lib/data";
import { entryNo, formatDate, formatYenDisplay, walletLabel } from "@/lib/format";
import { PayableHistory } from "../_components/payable-history";
import { EditFeeWithholding } from "../_components/fee-withholding-fields";
import { defaultFeeDraft } from "../_lib/fee-draft";
import { CancelPayableButton, ChangeScheduleButton } from "../_components/payable-operations";
import {
  CancelPayablePaymentButton,
  PayPayableButton,
  type PaySheetModel,
} from "../_components/payment-controls";
import { payableName, payablesListHref } from "../_lib/view";

export const metadata: Metadata = { title: "支払の詳細" };

function Band({ tone = "muted", children }: { tone?: "muted" | "warn"; children: ReactNode }) {
  return (
    <p
      className={`rounded-lg px-3.5 py-2.5 text-[14px] ${
        tone === "warn" ? "bg-warn-soft text-warn" : "bg-surface-2 text-text"
      }`}
    >
      {children}
    </p>
  );
}

function EntryLink({ entry }: { entry: { id: string; no: number } }) {
  return (
    <BooksLink href={`/entries/${entry.id}`} className="font-bold underline underline-offset-4">
      {entryNo(entry.no)}
    </BooksLink>
  );
}

/** The bands of the detail (25 §7.2), only the ones that apply. */
function Bands({ detail, books }: { detail: PayableDetail; books: boolean }) {
  const bands: ReactNode[] = [];
  const reregister = detail.actions.reregister ? (
    <Link
      href={`/payables/new?document=${detail.documentId}`}
      className="ml-2 font-bold underline underline-offset-4"
    >
      登録し直す
    </Link>
  ) : null;
  if (detail.document.status === "voided") {
    bands.push(
      <Band key="voided" tone="warn">
        証憑が無効です（理由: {detail.document.voidReason ?? "—"}）。
        {detail.document.replacedById ? (
          <Link
            href={`/payables/${detail.document.replacedById}`}
            className="ml-1 font-bold underline underline-offset-4"
          >
            差し替え後の支払を開く
          </Link>
        ) : (
          "一覧には出しません"
        )}
      </Band>,
    );
  }
  if (detail.overdue && detail.dueDate) {
    bands.push(
      <Band key="overdue" tone="warn">
        支払期日 {formatDate(detail.dueDate)} を {detail.overdueDays} 日過ぎています
      </Band>,
    );
  }
  if (detail.state === "partial") {
    bands.push(
      <Band key="partial">
        一部支払（支払済み {formatYenDisplay(detail.paid)} 円 / 残り{" "}
        {formatYenDisplay(detail.remaining)} 円）
      </Band>,
    );
  }
  if (detail.state === "paid") {
    const last = detail.payments.at(-1);
    bands.push(
      <Band key="paid">支払済み{last ? `（${formatDate(last.paidOn)} に支払）` : ""}</Band>,
    );
  }
  if (detail.state === "cancelled") {
    bands.push(
      <Band key="cancelled" tone="warn">
        取消
        {books ? (
          <>
            （計上の仕訳 <EntryLink entry={detail.registration} /> は取消済みです
            {detail.registration.voidReason ? `。理由: ${detail.registration.voidReason}` : ""}）
          </>
        ) : (
          detail.registration.voidReason && `（${detail.registration.voidReason}）`
        )}
        {reregister}
      </Band>,
    );
  }
  if (detail.actions.cancelBlocked) {
    bands.push(
      <Band key="cancel-blocked">
        {detail.payments.length > 0
          ? "登録を取り消すには、先に支払を取り消してください"
          : detail.actions.cancelBlocked}
      </Band>,
    );
  }
  if (bands.length === 0) return null;
  return <div className="mb-4 flex flex-col gap-2">{bands}</div>;
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-[12px] font-bold text-muted md:pt-0.5">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </>
  );
}

/** 事実の表 (25 §7.2). */
function Facts({ detail, books }: { detail: PayableDetail; books: boolean }) {
  const terms = detail.partner?.paymentTerms ?? null;
  // The registration's own description fills every line left empty: it tells the lines nothing.
  const described = new Set(detail.expenses.map((line) => line.description)).size > 1;
  const fee =
    detail.remaining > 0n && detail.withholding && detail.withholding.withheld > 0n
      ? detail.withholding
      : null;
  return (
    <dl className="grid grid-cols-1 gap-x-6 gap-y-1.5 rounded-card border border-border bg-surface px-4 py-4 text-[14px] md:grid-cols-[136px_minmax(0,1fr)] md:gap-y-2.5">
      <Fact label="取引先">
        {detail.partnerName || "—"}
        {terms ? (
          <span className="ml-2 text-[12px] text-muted">{describePaymentTerms(terms)}</span>
        ) : null}
      </Fact>
      <Fact label="請求書の日付">
        <span className="num">{formatDate(detail.invoiceDate)}</span>
      </Fact>
      <Fact label="支払期日">
        <span className="num">{detail.dueDate ? formatDate(detail.dueDate) : "期日なし"}</span>
      </Fact>
      <Fact label="金額（計上額）">
        <span className="num">{formatYenDisplay(detail.amount)} 円</span>
      </Fact>
      <Fact label="残り">
        <span className="num text-[20px] font-extrabold">
          {formatYenDisplay(detail.remaining > 0n ? detail.remaining : 0n)}
        </span>{" "}
        円
      </Fact>
      {fee ? (
        <>
          <Fact label="源泉所得税（予定）">
            <span className="num">{formatYenDisplay(fee.withheld)} 円</span>
            {fee.dueDate ? (
              <span className="ml-2 text-[12px] text-muted">
                納付期限 {formatDate(fee.dueDate)}
              </span>
            ) : null}
          </Fact>
          <Fact label="差引支払額">
            <span className="num">{formatYenDisplay(fee.net)} 円</span>
          </Fact>
        </>
      ) : null}
      {detail.expenses.length > 1 ? (
        <Fact label="内訳">
          <table className="w-full table-fixed text-left text-sm break-words">
            <thead>
              <tr>
                <th>科目・税区分</th>
                <th className="text-right">金額（税込）</th>
              </tr>
            </thead>
            <tbody>
              {detail.expenses.map((line, index) => (
                <tr key={index} className="border-t border-border">
                  <td className="py-2">
                    {line.accountName}
                    <div className="text-xs text-muted">
                      {line.taxCategoryName} {line.segmentName}
                    </div>
                    {described ? line.description : null}
                  </td>
                  <td className="num text-right">
                    {line.gross === null ? "—" : formatYenDisplay(line.gross) + " 円"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Fact>
      ) : (
        <Fact label="科目">
          {detail.expenses.length === 0
            ? "—"
            : detail.expenses.map((line) => (
                <span key={`${line.accountId}-${line.taxCategoryCode}`} className="block">
                  {line.accountCode} {line.accountName}
                  <span className="ml-2 text-[12px] text-muted">
                    {line.taxCategoryName}
                    {line.segmentName ? ` · ${line.segmentName}` : ""}
                  </span>
                </span>
              ))}
        </Fact>
      )}
      <Fact label="支払元の予定">{detail.plannedWallet?.name ?? "—"}</Fact>
      {books && (
        <Fact label="計上の仕訳">
          <EntryLink entry={detail.registration} />
          {detail.registration.status === "voided" ? (
            <span className="ml-2 text-[12px] text-muted">取消済み</span>
          ) : null}
        </Fact>
      )}
      {detail.document.externalNumber ? (
        <Fact label="先方番号">{detail.document.externalNumber}</Fact>
      ) : null}
      <Fact label="証憑">
        <span className="mr-2">{detail.document.originalName ?? "ファイル名なし"}</span>
        <a
          href={`/api/documents/${detail.document.id}/file`}
          target="_blank"
          rel="noopener"
          className="mr-3 font-bold underline underline-offset-4"
        >
          証憑を開く
        </a>
        {books && (
          <Link
            href={`/documents/${detail.document.id}`}
            className="text-[13px] text-muted underline underline-offset-4"
          >
            証憑の詳細を開く
          </Link>
        )}
      </Fact>
    </dl>
  );
}

function paymentColumns(withholding: boolean, books: boolean) {
  return {
    columns: `96px minmax(0,1fr) 104px ${withholding ? "120px " : ""}104px 88px ${books ? "80px " : ""}88px`,
    mobileColumns: "minmax(0,1fr) auto",
  };
}

/** 支払の表 (25 §7.2): the payments in force (cancelled ones no longer count, so they leave). */
function Payments({ detail, books }: { detail: PayableDetail; books: boolean }) {
  // A replacement carries the payable now: its payments are cancelled there.
  const cancellable = detail.document.replacedById === null;
  const withholding = detail.payments.some((payment) => payment.withheld > 0n);
  const columns = paymentColumns(withholding, books);
  return (
    <section aria-labelledby="payable-payments" className="mt-8">
      <h2 id="payable-payments" className="mb-3 text-[15px] font-extrabold">
        支払
      </h2>
      {detail.payments.length === 0 ? (
        <p className="text-[13px] text-muted">支払の記録はありません</p>
      ) : (
        <Table label="支払" minWidth={680}>
          <TableHead {...columns}>
            <Th>日付</Th>
            <Th>口座</Th>
            <Th align="right">出金額（円）</Th>
            {withholding ? <Th align="right">源泉所得税（円）</Th> : null}
            <Th align="right">充当額（円）</Th>
            <Th align="right">手数料（円）</Th>
            {books && <Th>仕訳</Th>}
            <Th>操作</Th>
          </TableHead>
          {detail.payments.map((payment) => (
            <TableRow key={payment.entryId} {...columns}>
              <Td sm="full">
                <span className="num">{formatDate(payment.paidOn)}</span>
                <span className="ml-2 md:hidden">{payment.wallet?.name ?? "—"}</span>
              </Td>
              <Td sm="hide" className="truncate">
                {payment.wallet?.name ?? "—"}
                {payment.walletTransactionId ? (
                  <span className="ml-1.5 text-[12px] text-muted">明細から</span>
                ) : null}
              </Td>
              <Td sm="hide" align="right">
                {formatYenDisplay(payment.amount)}
              </Td>
              {(books || payment.withheld > 0n || payment.fee > 0n) && (
                <span role="cell" className="min-w-0 text-[12px] md:hidden">
                  <EntryLink entry={{ id: payment.entryId, no: payment.no }} />
                  {payment.withheld > 0n ? (
                    <span className="ml-2 text-muted">
                      源泉 {formatYenDisplay(payment.withheld)}
                    </span>
                  ) : null}
                  {payment.fee > 0n ? (
                    <span className="ml-2 text-muted">手数料 {formatYenDisplay(payment.fee)}</span>
                  ) : null}
                </span>
              )}
              {withholding ? (
                <Td sm="hide" align="right">
                  {payment.withheld === 0n ? "—" : formatYenDisplay(payment.withheld)}
                </Td>
              ) : null}
              <Td align="right" className="font-bold">
                {formatYenDisplay(payment.applied)}
              </Td>
              <Td sm="hide" align="right">
                {payment.fee === 0n ? "—" : formatYenDisplay(payment.fee)}
              </Td>
              {books && (
                <Td sm="hide" className="text-[13px]">
                  <EntryLink entry={{ id: payment.entryId, no: payment.no }} />
                </Td>
              )}
              <Td sm="full" className={`text-[13px] ${cancellable ? "" : "hidden md:block"}`}>
                {cancellable ? (
                  <CancelPayablePaymentButton
                    documentId={detail.documentId}
                    entryId={payment.entryId}
                    withdrawalPayments={payment.withdrawalPayments}
                    entryNoValue={payment.no}
                    fromStatement={payment.walletTransactionId !== null}
                    remainingAfter={formatYenDisplay(
                      (detail.remaining > 0n ? detail.remaining : 0n) + payment.applied,
                    )}
                  />
                ) : null}
              </Td>
            </TableRow>
          ))}
        </Table>
      )}
    </section>
  );
}

/** 支払の詳細 (25 §7.2): the bands, the facts, the operations, the payments and the history. */
export default async function PayableDetailPage({
  params,
  searchParams,
}: PageProps<"/payables/[id]">) {
  const { id } = await params;
  const query = await searchParams;
  const origin = actionReturn(query.actionReturn);
  const { books } = await loadCompanyFeatures();
  const prisma = await db();
  const today = todayInJapan();
  const detail = await getPayableDetail(prisma, id, { today });
  if (!detail) notFound();
  const history = await loadPayableHistory(prisma, id);
  const { actions } = detail;
  const name = payableName(detail.partnerName);
  const withholding = detail.withholding;
  const feeKind = FEE_WITHHOLDING_KINDS.find((kind) => kind === withholding?.kind);

  const needsWallets = actions.pay || actions.update;
  const options = needsWallets ? await loadPayableFormOptions(prisma) : null;
  const wallets = (options?.wallets ?? []).map((wallet) => ({
    id: wallet.id,
    label: walletLabel(wallet),
    isBank: wallet.kind === "bank",
  }));
  let payModel: PaySheetModel | null = null;
  if (actions.pay && withholding?.kind !== "unknown") {
    const candidates = await loadPaymentCandidates(prisma, id);
    payModel = {
      documentId: id,
      name,
      remaining: detail.remaining.toString(),
      invoiceDate: detail.invoiceDate,
      today,
      plannedWalletId: detail.plannedWallet?.isActive ? detail.plannedWallet.id : null,
      wallets,
      ...(withholding && feeKind
        ? {
            withholding: {
              kind: feeKind,
              total: detail.amount.toString(),
              base: withholding.baseAmount.toString(),
              override: withholding.overrideTax?.toString() ?? null,
              estimatedTax: withholding.withheld.toString(),
            },
          }
        : {}),
      candidates: candidates.map((candidate) => ({
        id: candidate.id,
        walletId: candidate.walletId,
        walletName: candidate.walletName,
        txnDate: candidate.txnDate,
        description: candidate.description,
        amount: candidate.amount.toString(),
      })),
    };
  }

  const meta = [
    detail.overdue ? `期限超過（${detail.overdueDays} 日）` : PAYABLE_STATE_LABELS[detail.state],
    detail.dueDate ? `期日 ${formatDate(detail.dueDate)}` : "期日なし",
    `残り ${formatYenDisplay(detail.remaining > 0n ? detail.remaining : 0n)} 円`,
  ].join(" · ");

  return (
    <>
      <PageHeader
        title={<span className="wrap-anywhere">{name}</span>}
        meta={meta}
        back={origin?.back ?? { href: payablesListHref(query.list), label: "経費・支払" }}
        actions={
          <>
            {payModel ? (
              <PayPayableButton model={payModel} completedHref={origin?.completed} />
            ) : null}
            {actions.update ? (
              <ChangeScheduleButton
                documentId={id}
                name={name}
                invoiceDate={detail.invoiceDate}
                dueDate={detail.dueDate}
                walletId={detail.plannedWallet?.id ?? null}
                wallets={wallets}
              />
            ) : null}
            {actions.cancel ? (
              <CancelPayableButton
                documentId={id}
                name={name}
                registrationNo={detail.registration.no}
              />
            ) : null}
            {actions.reregister ? (
              <ButtonLink
                href={withActionReturn(`/payables/new?document=${id}`, origin?.back.href)}
                size="sm"
                variant="primary"
              >
                登録し直す
              </ButtonLink>
            ) : null}
          </>
        }
      />
      <Bands detail={detail} books={books} />
      <Facts detail={detail} books={books} />
      {actions.pay &&
      detail.remaining === detail.amount &&
      detail.hasWithholdingTarget &&
      (detail.partner?.isIndividual === true || withholding) ? (
        <EditFeeWithholding
          documentId={id}
          amount={detail.amount.toString()}
          date={detail.dueDate ?? today}
          headcount={options?.feeSpecialDueHeadcount ?? 0}
          specialDueApproved={options?.feeSpecialDueApproved ?? false}
          defaultKind={feeKind}
          initial={{
            ...defaultFeeDraft(feeKind),
            kind: withholding?.kind === "unknown" ? "unknown" : (feeKind ?? "none"),
            baseAmount:
              withholding && withholding.baseAmount !== detail.amount
                ? withholding.baseAmount.toString()
                : "",
            invoiceTax: withholding?.overrideTax?.toString() ?? "",
            useInvoice: withholding?.overrideTax !== null && withholding?.overrideTax !== undefined,
            specialDue: withholding?.specialDue ?? false,
          }}
        />
      ) : null}
      <Payments detail={detail} books={books} />
      <PayableHistory rows={history} />
      <OwnDetail on="payable" id={id} />
    </>
  );
}
