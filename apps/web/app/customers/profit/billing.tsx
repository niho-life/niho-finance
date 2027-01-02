import { getCustomerBilling, getDealProfitWithBilling } from "@niho-finance/db";
import type { Feature } from "@/features/types";
import { BillingControls } from "./billing-controls";

export const customerBilling: NonNullable<Feature["customerBilling"]> = async (
  db,
  customerId,
  view,
  PartnerPicker,
) => {
  const data = await getCustomerBilling(db, customerId);
  if (!data) return null;
  return {
    data: {
      ...data,
      unbilled: data.unbilled.map((deal) => ({ ...deal, href: "/customers/deals/" + deal.id })),
    },
    PartnerPicker,
    Section: view.Section,
    Controls: BillingControls,
    headline: <view.Headline totals={data.totals} />,
  };
};

export const dealBilling: NonNullable<Feature["dealBilling"]> = async (db, dealId, view) => {
  const { result, billing: data } = await getDealProfitWithBilling(db, dealId);
  if (!data || (!data.rows.length && data.totals.unbilled === null && !result?.deal.ordered))
    return { result, billing: null };
  return {
    result,
    billing: {
      summary: (
        <section className="grid min-w-0 gap-3">
          <h2 className="font-bold">請求と入金（税込）</h2>
          <view.Amounts totals={data.totals} />
        </section>
      ),
      details: Object.fromEntries(
        data.rows.map((row) => [
          row.id,
          <view.Status key={row.id} row={row} today={data.today} showBalance />,
        ]),
      ),
    },
  };
};
