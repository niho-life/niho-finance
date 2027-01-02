import type { InvoiceDetail } from "@niho-finance/db";
import { invoicePaymentInstructions } from "@niho-finance/ledger";
import Link from "next/link";
import { StripeSettingsLink } from "./stripe-settings-link";

const linkClass = "inline-flex min-h-11 items-center font-bold underline";

export function PaymentReview({ detail, editHref }: { detail: InvoiceDetail; editHref: string }) {
  const { bank, card, directDebit } = invoicePaymentInstructions(detail);
  const amountProblem = detail.cardAmountProblem;
  return (
    <div className="mb-2 text-sm">
      <p>
        お支払い方法{" "}
        {[bank && "口座振込", card && "カード決済", directDebit && "口座振替"]
          .filter(Boolean)
          .join("・")}
      </p>
      {bank && !detail.issuer.bankAccount ? (
        <p className="text-danger">
          振込先が未登録です{" "}
          <Link className={linkClass} href="/invoices/settings#bank-account">
            振込先を設定する
          </Link>
        </p>
      ) : null}
      {card && detail.cardPaymentProblem ? (
        <p className="text-danger">
          {detail.cardPaymentProblem} <StripeSettingsLink />
        </p>
      ) : null}
      {amountProblem ? (
        <p className="text-danger">
          {amountProblem}{" "}
          <Link className={linkClass} href={editHref}>
            請求書を編集する
          </Link>
        </p>
      ) : null}
    </div>
  );
}
