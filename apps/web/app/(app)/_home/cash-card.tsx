import type { CalendarDate, Money } from "@niho-finance/ledger";
import type { CashWalletRow } from "@niho-finance/reports";
import { formatAmountDisplay, formatDate } from "@/lib/format";
import { ButtonLink } from "@/components/ui/button";
import { HomeCard } from "./card";
import { WalletCards } from "./wallet-cards";

/**
 * 現預金 (14-reports §9): one card with the total on `asOf` (the same number as the cash tab), 「…
 * 時点」, the balances owed on the wallets that are not cash, and the cash wallets underneath,
 * divided by thin lines (no cards inside it, D14).
 */
export function CashCard({
  href,
  total,
  asOf,
  owed,
  wallets,
  className = "",
}: {
  /** The cash tab on the same day. */
  href?: string;
  total: Money;
  asOf: CalendarDate;
  /** 「カード未払 n 円 · 役員立替 n 円」 (`owedSummary`). */
  owed: string | null;
  wallets: readonly CashWalletRow[];
  className?: string;
}) {
  return (
    <HomeCard id="home-cash" title="現預金" href={href} className={className}>
      <p className="num text-[32px] leading-tight font-extrabold tracking-tight">
        {formatAmountDisplay(total)}
        <span className="ml-1 text-[14px] font-semibold text-muted">円</span>
      </p>
      <p className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-[12px] text-muted">
        <span>{formatDate(asOf)} 時点</span>
        {owed ? <span className="num">{owed}</span> : null}
      </p>
      {wallets.length > 0 ? (
        <>
          <details className="mt-3 rounded-lg border border-border px-3 md:hidden">
            <summary className="flex min-h-10 cursor-pointer list-none items-center justify-between text-[13px] font-bold marker:hidden">
              口座内訳
              <span aria-hidden="true" className="text-muted-2">
                ＋
              </span>
            </summary>
            <WalletCards wallets={wallets} />
          </details>
          <div className="mt-3 hidden md:block">
            <WalletCards wallets={wallets} />
          </div>
        </>
      ) : (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3 text-[14px] text-muted">
          <p>現預金の口座は未登録です</p>
          <ButtonLink href="/imports" size="sm">
            口座と取込を設定
          </ButtonLink>
        </div>
      )}
    </HomeCard>
  );
}
