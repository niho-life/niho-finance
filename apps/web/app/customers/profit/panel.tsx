import { getTargetDeals, type DealTarget } from "@niho-finance/db";
import { db } from "@/lib/data";
import { formatAmountDisplay as yen } from "@/lib/format";
import { ButtonLink } from "@/components/ui/button";
import Link from "next/link";
import { LinkActions } from "./link-actions";
import { AttachDeal } from "./attach-deal";

export async function DealPanel(ref: DealTarget) {
  const target = await getTargetDeals(await db(), ref);
  if (!target || (!target.recipient && !target.candidate && !target.deals.length && !target.via))
    return null;
  const { deals, via, quoteDealId } = target;
  const rest = target.basis - deals.reduce((sum, d) => sum + d.amount, 0n);
  return (
    <section className="my-4 grid gap-2 break-words">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-bold">
          案件{ref.kind !== "recurring" && (target.exempt ? "（税込）" : "（税抜）")}
        </h2>
        {via ? (
          <ButtonLink href={"/invoices/" + via.invoiceId}>{via.label}を開く</ButtonLink>
        ) : (
          target.candidate &&
          !deals.some((d) => d.linkId) && (
            <AttachDeal
              refTarget={ref}
              options={target.options}
              orders={target.orders}
              partnerId={target.partnerId}
              inherited={!!deals.length}
            />
          )
        )}
        {quoteDealId && (
          <ButtonLink href={"/customers/deals/" + quoteDealId + "/orders/new?quote=" + ref.id}>
            受注にする
          </ButtonLink>
        )}
      </div>
      {target.recipient && (
        <p className="flex flex-wrap items-center gap-x-3 [overflow-wrap:anywhere]">
          <span className="text-sm text-muted">宛先の顧客</span>
          <Link
            className="inline-flex min-h-11 items-center text-primary-ink"
            href={"/customers/" + target.recipient.id}
          >
            {target.recipient.name}
          </Link>
        </p>
      )}
      {target.needsReview && <p className="text-danger">金額が変わりました。分け直してください</p>}
      {!deals.length && <p className="text-muted">なし</p>}
      {deals.map((d) => (
        <div key={d.id} className="flex flex-wrap items-center gap-3 border-b border-border pb-2">
          <Link href={"/customers/deals/" + d.id} className="text-primary-ink underline">
            {d.customer} {d.title}
          </Link>
          {d.source && <span className="text-muted">（{d.source} から引き継ぐ）</span>}
          <span className="num ml-auto">
            {ref.kind === "recurring" ? "毎回の請求書の全額" : yen(d.amount) + " 円"}
          </span>
          {!via && d.linkId && (
            <LinkActions
              dealId={d.id}
              others={target.options.filter((o) => o.id !== d.id)}
              row={{
                kind: ref.kind,
                mixed: target.mixed,
                title: target.title,
                linkId: d.linkId,
                amount: d.markedAmount,
                basis: target.basis,
                exempt: target.exempt,
              }}
            />
          )}
        </div>
      ))}
      {deals.length > 0 && ref.kind !== "recurring" && !target.mixed && rest > 0n && (
        <p className="flex justify-between gap-3 text-muted">
          <span>案件なし</span>
          <span className="num">{yen(rest)} 円</span>
        </p>
      )}
    </section>
  );
}
