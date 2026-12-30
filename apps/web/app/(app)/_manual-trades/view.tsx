import {
  fromDbDate,
  tradeOrigin,
  carriedTradeCutoff,
  getSaleReceiptCandidate,
  getManualOpenTrade,
  listStatementDeposits,
  loadEntryFormOptions,
  todayInJapan,
  type ManualOpenTradeDirection,
  type ManualOpenTradeSummary,
} from "@niho-finance/db";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ButtonLink } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { db } from "@/lib/data";
import { entryNo, formatDate, formatYenDisplay, walletLabel } from "@/lib/format";
import { defaultEntryDate } from "../entries/_components/entry-date";
import { addDays } from "@niho-finance/ledger";
import { newSaleReceiptHref, receiptDetailHref } from "../sales/receipt-links";
import { CancelManualTradeButton, ManualTradeSettlementForm } from "./controls";

export function manualTradeHref(direction: ManualOpenTradeDirection, id: string, listQuery = "") {
  const href = `/${direction === "receivable" ? "receivables" : "payables"}/manual/${id}`;
  return direction === "payable" && listQuery
    ? `${href}?list=${encodeURIComponent(listQuery)}`
    : href;
}

function JournalLink({ journal }: { journal: { id: string; no: number } }) {
  return (
    <Link href={`/entries/${journal.id}`} className="font-bold underline underline-offset-4">
      {entryNo(journal.no)}
    </Link>
  );
}

export function ManualTradeList({
  items,
  registered,
}: {
  items: ManualOpenTradeSummary[];
  registered: ManualOpenTradeSummary | null;
}) {
  if (items.length === 0 && !registered) return null;
  const ordered = registered
    ? [registered, ...items.filter((item) => item.id !== registered.id)]
    : items;
  return (
    <section aria-labelledby="manual-trades-title" className="mb-5">
      <h2 id="manual-trades-title" className="mb-2 text-sm font-bold">
        後日入出金
      </h2>
      <ul className="divide-y divide-border rounded-card border border-border">
        {ordered.map((item) => (
          <li
            key={item.id}
            className={`grid grid-cols-[minmax(0,1fr)_auto] gap-2 rounded-card p-3 ${registered?.id === item.id ? "bg-surface-2" : ""}`}
          >
            <div className="min-w-0 break-words">
              {registered?.id === item.id ? (
                <p className="text-xs font-bold" role="status">
                  登録しました
                </p>
              ) : null}
              <Link
                className="font-bold underline underline-offset-4"
                href={manualTradeHref(item.direction, item.id)}
              >
                {tradeOrigin(item).title}
              </Link>
              <p className="text-sm text-muted">
                {item.partner.name} · 期日 {formatDate(fromDbDate(item.dueDate))}
              </p>
            </div>
            <div className="text-right text-sm">
              <p>{item.cancelEntryId ? "取消済み" : item.balance === 0n ? "入出金済み" : "残額"}</p>
              <p className="num font-bold">{formatYenDisplay(item.balance || item.amount)} 円</p>
              {item.journalEntry ? <JournalLink journal={item.journalEntry} /> : "引き継ぎ"}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

export async function ManualTradePage({
  id,
  direction,
  back,
}: {
  id: string;
  direction: ManualOpenTradeDirection;
  back?: string;
}) {
  const prisma = await db();
  const [item, options] = await Promise.all([
    getManualOpenTrade(prisma, id),
    loadEntryFormOptions(prisma),
  ]);
  if (!item || item.direction !== direction) notFound();
  const incoming = direction === "receivable";
  const label = incoming ? "入金" : "支払";
  const active = item.settlements.some((settlement) => !settlement.reversalEntryId);
  const today = todayInJapan();
  const origin = tradeOrigin(item);
  const entryDate = origin.date;
  const earliest = origin.entry ? entryDate : addDays((await carriedTradeCutoff(prisma)).date, 1);
  const anchor = item.settlements.find((row) => !row.reversalEntryId);
  const sale =
    incoming && !item.balance && anchor && !origin.entry
      ? await getSaleReceiptCandidate(prisma, anchor.journalEntryId)
      : null;
  const open = item.balance > 0n && !item.cancelEntry;
  // An untouched statement line of the same amount is almost always this deposit: recording it by
  // hand as well would leave the line to be booked twice.
  const deposits =
    incoming && open
      ? (await listStatementDeposits(prisma, { from: earliest }))
          .filter((deposit) => deposit.remaining === item.balance)
          .slice(0, 3)
      : [];
  const paymentDate = defaultEntryDate(today < earliest ? earliest : today, options.fiscalYears);
  const settlementForm = (
    <ManualTradeSettlementForm
      key={item.balance.toString()}
      tradeId={item.id}
      incoming={incoming}
      wallets={options.wallets
        .filter(
          (wallet) =>
            wallet.isActive &&
            (wallet.accountKind === "asset" || (!incoming && wallet.accountKind === "liability")),
        )
        .map((wallet) => ({ id: wallet.id, label: walletLabel(wallet) }))}
      date={paymentDate < entryDate ? entryDate : paymentDate}
      earliest={entryDate}
      amount={formatYenDisplay(item.balance)}
    />
  );
  return (
    <>
      <PageHeader
        title={origin.title}
        meta={item.partner.name}
        back={
          incoming
            ? { href: back ?? "/sales?queue=receivable", label: "売上・請求" }
            : { href: back ?? "/expenses?queue=due", label: "経費・支払" }
        }
      />
      <div className="flex max-w-3xl flex-col gap-4">
        <dl className="grid grid-cols-2 gap-2 break-words rounded-card border border-border p-4 text-sm">
          <dt>発生日</dt>
          <dd>{formatDate(entryDate)}</dd>
          <dt>{label}期日</dt>
          <dd>{formatDate(fromDbDate(item.dueDate))}</dd>
          <dt>計上額</dt>
          <dd className="num">{formatYenDisplay(item.amount)} 円</dd>
          <dt>残額</dt>
          <dd className="num font-bold">{formatYenDisplay(item.balance)} 円</dd>
          <dt>{origin.entry ? "発生仕訳" : "取引の種類"}</dt>
          <dd>{item.journalEntry ? <JournalLink journal={item.journalEntry} /> : "引き継ぎ"}</dd>
          {item.cancelEntry ? (
            <>
              <dt>取消仕訳</dt>
              <dd>
                <JournalLink journal={item.cancelEntry} />
              </dd>
            </>
          ) : null}
        </dl>
        {deposits.length ? (
          <section className="rounded-card border border-border p-4">
            <h2 className="mb-2 font-bold">一致する入金明細</h2>
            <ul className="divide-y divide-border">
              {deposits.map((deposit) => (
                <li
                  key={deposit.id}
                  className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"
                >
                  <span className="min-w-0 break-words">
                    {formatDate(deposit.date)} · {deposit.walletName} · {deposit.description}
                  </span>
                  <span className="ml-auto flex items-center gap-3">
                    <span className="num font-bold">{formatYenDisplay(deposit.remaining)} 円</span>
                    <ButtonLink
                      href={`/invoices/apply?statement=${deposit.id}&from=receivables&target=${item.id}`}
                      size="sm"
                      variant="primary"
                      className="max-md:min-h-11"
                    >
                      入金に充てる
                    </ButtonLink>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        {!open ? null : deposits.length ? (
          <details>
            <summary className="cursor-pointer py-2 text-sm font-bold">
              明細を使わずに入金を登録
            </summary>
            {settlementForm}
          </details>
        ) : (
          settlementForm
        )}
        {item.settlements.length ? (
          <section className="rounded-card border border-border p-4">
            <h2 className="mb-2 font-bold">{label}履歴</h2>
            <ul className="divide-y divide-border">
              {item.settlements.map((settlement) => (
                <li
                  key={settlement.id}
                  className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"
                >
                  <span>
                    {formatDate(fromDbDate(settlement.journalEntry.entryDate))} ·{" "}
                    <JournalLink journal={settlement.journalEntry} />
                  </span>
                  <span className="num font-bold">{formatYenDisplay(settlement.amount)} 円</span>
                  {settlement.reversalEntry ? (
                    <span>
                      取消済み · <JournalLink journal={settlement.reversalEntry} />
                    </span>
                  ) : settlement.statementLineId &&
                    !(item.direction === "payable" && settlement.journalEntry.depositAllocation) ? (
                    <Link
                      href={
                        item.direction === "receivable"
                          ? `/invoices/apply?statement=${settlement.statementLineId}&from=receivables`
                          : "/statements?status=registered"
                      }
                      className="underline underline-offset-4"
                    >
                      明細を開く
                    </Link>
                  ) : (
                    <CancelManualTradeButton
                      withdrawalPayments={settlement.withdrawalPayments}
                      id={settlement.id}
                      kind="settlement"
                      label={`${label}を取り消す`}
                    />
                  )}
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        {sale ? (
          <Link
            className="underline"
            href={
              sale.currentReceiptId
                ? receiptDetailHref(sale.currentReceiptId, "")
                : newSaleReceiptHref(sale.id, "")
            }
          >
            {sale.currentReceiptId ? "領収書を開く" : "領収書を作る"}
          </Link>
        ) : null}
        {item.cancelEntry || item.voidedAt ? (
          <p className="text-sm">取引を取り消しました</p>
        ) : active ? (
          <p className="text-sm text-muted">
            {origin.entry
              ? `取引を取り消すには、先に登録した${label}を取り消してください。`
              : `引き継ぎを取り消すには、先に登録した${label}を取り消してください。`}
          </p>
        ) : (
          <div className="flex justify-end">
            <CancelManualTradeButton
              id={item.id}
              kind={origin.entry ? "trade" : "carried"}
              label={origin.entry ? "取引を取り消す" : "引き継ぎを取り消す"}
            />
          </div>
        )}
      </div>
    </>
  );
}
