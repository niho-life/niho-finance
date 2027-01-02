// Requires features: deal-profit
import {
  orderQuantities,
  computeInvoiceTotals,
  parseQuantity,
  parseUnitPrice,
  SALES_TAX_CATEGORY_CODES,
  type SalesTaxCategoryCode,
} from "@niho-finance/ledger";
import { features } from "./features";
import { orderRecords, orderLines } from "./order-documents";
import { visibleCustomer } from "./customers";
import { customerPartnerId } from "./deal-profit";
import { fromDbDate, toDbDate, todayInJapan } from "./dates";
import { loadTaxRules } from "./tax-rules";
import type { ReadOrderInput } from "./document-deal-types";
import type { Db } from "./audit";
export { orderLines };

export async function orderFormOptions(db: Db, partnerId: string | null) {
  const [categories, taxRules, company, partner] = await Promise.all([
    db.taxCategory.findMany({
      where: { code: { in: [...SALES_TAX_CATEGORY_CODES] } },
      select: { code: true, name: true, isActive: true },
    }),
    loadTaxRules(db),
    db.company.findFirst({ orderBy: { createdAt: "asc" }, select: { invoiceRounding: true } }),
    partnerId
      ? db.partner.findUnique({ where: { id: partnerId }, select: { invoiceRounding: true } })
      : null,
  ]);
  return {
    taxCategories: categories.map((c) => ({ ...c, code: c.code as SalesTaxCategoryCode })),
    taxRules,
    items: await features.find((f) => f.invoiceItems)?.invoiceItems?.(db),
    rounding: partner?.invoiceRounding ?? company?.invoiceRounding ?? "truncate",
  };
}

export function unbilledOrderTotals(
  { order, progress }: Awaited<ReturnType<typeof orderRecords>>[number],
  rules: Awaited<ReturnType<typeof loadTaxRules>>,
  rounding: Parameters<typeof computeInvoiceTotals>[1]["rounding"],
) {
  const inputs = progress.rows
    .filter((r) => r.ordered > r.billed)
    .map((r) => ({
      quantity: r.ordered - r.billed,
      unitPrice: parseUnitPrice(r.line.unitPrice)!,
      taxCategoryCode: r.line.taxCategoryCode,
    }));
  return inputs.length
    ? computeInvoiceTotals(inputs, {
        issueDate: fromDbDate(order.dueOn ?? order.orderedOn),
        pricesIncludeTax: order.pricesIncludeTax,
        rounding,
        taxRules: rules,
      })
    : null;
}

export async function listOrders(
  db: Db,
  filter: {
    customerId?: string;
    dealId?: string;
    id?: string;
    q?: string;
    assigneeId?: string;
  } = {},
) {
  const q = filter.q?.trim();
  const orders = await db.dealOrder.findMany({
    where: {
      id: filter.id,
      dealId: filter.dealId,
      deletedAt: null,
      deal: {
        deletedAt: null,
        customerId: filter.customerId,
        assigneeId: filter.assigneeId || undefined,
        customer: visibleCustomer,
      },
      ...(q && {
        OR: [
          { title: { contains: q, mode: "insensitive" } },
          { orderNumber: { contains: q, mode: "insensitive" } },
          { deal: { customer: { name: { contains: q, mode: "insensitive" } } } },
        ],
      }),
    },
    include: {
      quote: { select: { number: true, lines: true, pricesIncludeTax: true } },
      deal: {
        select: {
          title: true,
          dealPlan: true,
          customer: {
            select: {
              id: true,
              name: true,
              erasedAt: true,
              partner: {
                select: {
                  id: true,
                  isActive: true,
                  invoiceRounding: true,
                  mergedInto: { select: { id: true, isActive: true, invoiceRounding: true } },
                },
              },
            },
          },
        },
      },
    },
    orderBy: [{ dueOn: { sort: "asc", nulls: "last" } }, { orderedOn: "desc" }, { id: "asc" }],
  });
  const today = todayInJapan();
  const [records, period, rules] = await Promise.all([
    orderRecords(
      db,
      orders.map((o) => o.id),
    ),
    db.fiscalYear.findFirst({
      where: { startDate: { lte: toDbDate(today) }, endDate: { gte: toDbDate(today) } },
    }),
    loadTaxRules(db),
  ]);
  const exempt = period?.consumptionTax === "exempt";
  const company = await db.company.findFirst({
    orderBy: { createdAt: "asc" },
    select: { invoiceRounding: true },
  });
  const recordsById = new Map(records.map((r) => [r.order.id, r]));
  return orders.flatMap((order) => {
    const record = recordsById.get(order.id);
    if (!record) return [];
    const totals = unbilledOrderTotals(
      record,
      rules,
      (order.deal.customer.partner?.mergedInto ?? order.deal.customer.partner)?.invoiceRounding ??
        company?.invoiceRounding ??
        "truncate",
    );
    const balance = totals
      ? exempt
        ? totals.total
        : totals.rates.reduce((sum, r) => sum + r.amountExclusive, 0n)
      : 0n;
    return [
      {
        ...record,
        order,
        exempt,
        balance,
        grossBalance: totals?.total ?? 0n,
        partnerId: customerPartnerId(order.deal.customer),
        completed: !!order.deal.dealPlan?.completedOn && !order.deal.dealPlan.deletedAt,
      },
    ];
  });
}
type OrderFormLine = NonNullable<Awaited<ReturnType<ReadOrderInput>>>["lines"][number];
export async function orderInput(db: Db, id: string, type: "invoice" | "delivery") {
  const row = (await listOrders(db, { id }))[0];
  if (!row) return null;
  const { order, lines, progress } = row;
  const quantities = orderQuantities(progress, type);
  return {
    title: order.title,
    partnerId: row.partnerId,
    dealId: order.dealId,
    pricesIncludeTax: order.pricesIncludeTax,
    revenueDate: type === "invoice" && progress.revenueDate ? fromDbDate(progress.revenueDate) : "",
    quantities,
    lines: lines.flatMap<OrderFormLine>((line) => {
      if (line.kind === "text")
        return [
          {
            kind: "text",
            name: line.name,
            date: "",
            quantity: "",
            unit: "",
            unitPrice: "",
            taxCategoryCode: "",
          },
        ];
      const row = quantities.find((r) => r.id === line.id);
      return row && parseQuantity(row.remaining)
        ? [
            {
              kind: "amount",
              date: "",
              name: line.name,
              orderLineId: line.id,
              quantity: row.quantity,
              unit: line.unit ?? "",
              unitPrice: line.unitPrice,
              taxCategoryCode: line.taxCategoryCode,
            },
          ]
        : [];
    }),
  };
}
