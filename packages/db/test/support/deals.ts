// Requires features: customers deal-profit hours invoicing
import {
  createCustomer,
  createDeal,
  createPartner,
  createRecurringInvoice,
  setCompanyFeature,
  type Tx,
} from "../../src";

export const owner = { actor: "owner@example.com" };
export async function dealFixture(tx: Tx) {
  for (const key of ["customers", "dealProfit", "hours", "invoicing"] as const)
    await setCompanyFeature(tx, key, true, owner);
  const user = await tx.user.findUniqueOrThrow({ where: { email: owner.actor } });
  const customer = await createCustomer(tx, { name: "架空商事", kind: "company" }, owner);
  const deal = await createDeal(tx, customer.id, { title: "試作" }, owner);
  const other = await createDeal(tx, customer.id, { title: "開発" }, owner);
  const partner = await createPartner(tx, { name: "架空の請求先", kind: "customer" }, owner);
  const recurring = await createRecurringInvoice(
    tx,
    {
      name: "架空の顧問料",
      partnerId: partner.id,
      title: "顧問料",
      pricesIncludeTax: false,
      note: "",
      revenueAccountId: "",
      segmentId: "",
      lines: [
        {
          name: "顧問料",
          quantity: "1",
          unit: "月",
          unitPrice: "50000",
          taxCategoryCode: "sales_10",
        },
      ],
      frequency: "monthly",
      issueDay: "25",
      targetMonthOffset: "0",
      dueMonths: "1",
      dueDay: "31",
      startDate: "2027-05-01",
      endDate: "",
    },
    owner,
  );
  return { user, deal, other, recurring };
}
