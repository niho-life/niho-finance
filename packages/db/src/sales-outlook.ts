import {
  addDays,
  nextRecurringInvoiceDates,
  recurringInvoiceDates,
  recurringInvoiceDueDate,
  type CalendarDate,
  type RecurringInvoiceSchedule,
} from "@niho-finance/ledger";
import {
  buildSalesOutlook,
  recurringOccurrences,
  type CashflowRecurringItem,
  type OutlookDeal,
  type OutlookProspect,
  type OutlookRound,
  type ReportSource,
} from "@niho-finance/reports";
import type { Db } from "./audit";
import { enabledFeatures, featureColumns } from "./company-features";
import { fromDbDate, fromDbDateOrNull } from "./dates";
import {
  calculateProfit,
  customerPartnerId,
  customerSelect,
  invoiceNet,
  readProfitSources,
} from "./deal-profit";
import { allocate } from "./deal-profit-math";
import { advanceStates, billingTerms, loadBillingSettings } from "./invoices";
import { orderRecords } from "./order-documents";
import { unbilledOrderTotals } from "./order-view";
import { madeInvoicesOf, recurringInvoiceScheduleOf, totalsOn } from "./recurring-invoices";
import { loadTaxRules } from "./tax-rules";

type Sources = Awaited<ReturnType<typeof readProfitSources>>;
type Rules = Awaited<ReturnType<typeof loadTaxRules>>;
type Billing = Awaited<ReturnType<typeof loadBillingSettings>>;
type Period = {
  today: CalendarDate;
  from: CalendarDate;
  through: CalendarDate;
  tableThrough?: CalendarDate;
};

const partnerFields = {
  id: true,
  mergedIntoId: true,
  invoiceRounding: true,
  billingClosingDay: true,
  billingDueMonths: true,
  billingDueDay: true,
} as const;
async function readPartners(db: Db) {
  return db.partner.findMany({ select: partnerFields });
}
type Partners = Awaited<ReturnType<typeof readPartners>>;

async function readDeals(
  db: Db,
  data: Sources,
  rules: Rules,
  billing: Billing,
  partners: Partners,
) {
  const results = calculateProfit(data, { show: "all" }).deals;
  const byId = new Map(data.deals.map((row) => [row.id, row]));
  const active = results.filter(
    (row) => row.ordered && !row.completed && row.stageKind !== "lost" && !row.customer.erased,
  );
  const advances = await db.invoice.findMany({
    where: { advance: true, status: { in: ["issued", "sent", "paid"] } },
    select: { id: true, number: true, payments: true, total: true },
  });
  const [records, states] = await Promise.all([
    orderRecords(
      db,
      active.flatMap((row) => byId.get(row.id)!.dealOrders.map((order) => order.id)),
    ),
    advanceStates(db, advances),
  ]);
  const partnerById = new Map(partners.map((row) => [row.id, row]));
  const recordsById = new Map(records.map((row) => [row.order.id, row]));
  const deals = new Map<string, OutlookDeal>();
  for (const row of active) {
    const deal = byId.get(row.id)!;
    const partnerId = customerPartnerId(deal.customer);
    const partner = partnerById.get(partnerId ?? "");
    const orders = deal.dealOrders.map((order) => {
      const record = recordsById.get(order.id)!;
      const totals = record.lines.length
        ? unbilledOrderTotals(record, rules, partner?.invoiceRounding ?? billing.invoiceRounding)
        : null;
      return {
        id: order.id,
        due: fromDbDateOrNull(order.dueOn),
        amount: order.amount,
        tax: order.taxAmount,
        unbilled: record.lines.length
          ? { net: totals?.amountExclusive ?? 0n, tax: totals?.taxTotal ?? 0n }
          : null,
      };
    });
    const cost = row.breakdown.expenses - row.actualExpenses;
    deals.set(row.id, {
      item: {
        id: row.id,
        label: row.title,
        counterparty: row.customer.name,
        date: null,
        href: `/customers/deals/${row.id}`,
      },
      partnerId,
      terms: billingTerms(partner ?? billing, billing),
      due: row.due,
      expectedOn: row.expectedOn,
      outstanding: row.netOutstanding,
      orders,
      recurringNet: 0n,
      advance: 0n,
      remainingCost: cost > 0n ? cost : 0n,
      purchases: [],
    });
  }
  for (const invoice of advances) {
    const target = data.targets.get(invoice.id);
    if (!target) continue;
    for (const part of allocate(
      invoice.total - states.get(invoice.id)!.used,
      target.split.shares,
    )) {
      const deal = deals.get(part.dealId ?? "");
      if (deal) deal.advance += part.amount;
    }
  }
  for (const target of data.targets.values()) {
    if (!target.purchase || target.remaining <= 0n) continue;
    const invoice = data.byInvoice.get(target.id)!;
    const partnerId = partnerById.get(invoice.partner.id)?.mergedIntoId ?? invoice.partner.id;
    const gross = new Map(
      allocate(target.remainingGross ?? target.remaining, target.split.shares).map((part) => [
        part.dealId,
        part.amount,
      ]),
    );
    for (const part of allocate(target.remaining, target.split.shares)) {
      deals.get(part.dealId ?? "")?.purchases.push({
        amount: part.amount,
        cashAmount: gross.get(part.dealId) ?? part.amount,
        due: fromDbDateOrNull(invoice.dueDate),
        partnerId,
      });
    }
  }
  return deals;
}

async function readProspects(
  db: Db,
  data: Sources | null,
  billing: Billing,
  partners: Partners,
): Promise<OutlookProspect[]> {
  const rows =
    data?.deals ??
    (await db.deal.findMany({
      where: {
        deletedAt: null,
        customer: { deletedAt: null, erasedAt: null },
        stage: { kind: "open", isActive: true, inOutlook: true },
      },
      include: { customer: customerSelect, stage: true },
    }));
  const terms = new Map(partners.map((row) => [row.id, billingTerms(row, billing)]));
  return rows.flatMap((row) => {
    if (
      row.stage.kind !== "open" ||
      !row.stage.isActive ||
      !row.stage.inOutlook ||
      row.customer.erasedAt ||
      ("dealOrders" in row && (row.dealOrders.length || row.dealPlan?.completedOn))
    )
      return [];
    const partnerId = customerPartnerId(row.customer);
    const due =
      "dealPlan" in row && !row.dealPlan?.deletedAt
        ? fromDbDateOrNull(row.dealPlan?.dueOn ?? null)
        : null;
    return [
      {
        item: {
          id: row.id,
          label: row.title,
          counterparty: row.customer.name,
          date: null,
          href: data
            ? `/customers/deals/${row.id}`
            : `/customers/${row.customer.id}?deal=${row.id}`,
        },
        amount: row.amount,
        partnerId,
        terms: terms.get(partnerId ?? "") ?? billingTerms(billing),
        due,
        expectedOn: fromDbDateOrNull(row.expectedOn),
      },
    ];
  });
}

// A linked schedule may outlast the visible columns. Stop as soon as its orders are covered.
function* futureRounds(
  schedule: RecurringInvoiceSchedule,
  after: CalendarDate,
  made: ReadonlyMap<string, unknown> | undefined,
) {
  let cursor = after;
  while (cursor < "9999-12-31") {
    const dates = nextRecurringInvoiceDates(schedule, { after: cursor, count: 12 });
    if (!dates.length) break;
    for (const date of dates) {
      if (date > "9999-12-31") return;
      if (!made?.has(date.slice(0, 7))) yield date;
    }
    cursor = dates.at(-1)!;
  }
}

async function readRounds(
  db: Db,
  period: Period,
  rules: Rules,
  billing: Billing,
  data: Sources | null,
  deals: Map<string, OutlookDeal>,
  recurring: readonly CashflowRecurringItem[],
) {
  const templates = await db.recurringInvoice.findMany({
    where: { isActive: true },
    include: { partner: { include: { mergedInto: true } } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  const made = await madeInvoicesOf(
    db,
    templates.map((row) => row.id),
  );
  const rounds: OutlookRound[] = [];
  const matches = () => ({
    recurringInvoiceMonths: new Map<string, Set<string>>(),
    recurringInvoiceOverlap: [] as string[],
  });
  const extended = matches();
  const table = period.tableThrough ? matches() : extended;
  for (const row of templates) {
    const schedule = recurringInvoiceScheduleOf(row);
    const partner = row.partner.mergedInto ?? row.partner;
    const rounding = partner.invoiceRounding ?? billing.invoiceRounding;
    const shares = data?.targets.get(row.id)?.split.shares ?? [];
    const linked = shares.filter((share) => deals.has(share.dealId ?? ""));
    const invoices = made.get(row.id);
    const dates = recurringInvoiceDates(schedule, {
      after: addDays(`${period.today.slice(0, 7)}-01` as CalendarDate, -1),
      through: period.through,
    });
    const terms = {
      partnerId: partner.id,
      accountId: row.revenueAccountId,
      segmentId: row.segmentId,

      item: {
        id: row.id,
        label: row.name,
        counterparty: partner.name,
        date: null,
        href: `/invoices/recurring/${row.id}`,
      },
    };
    function reserve(net: bigint) {
      const allocations: OutlookRound["allocations"] = [];
      for (const part of allocate(net, shares)) {
        const deal = deals.get(part.dealId ?? "");
        if (!deal) continue;
        deal.recurringNet += part.amount;
        allocations.push({ dealId: deal.item.id, amount: part.amount });
      }
      return allocations;
    }
    for (const invoice of invoices?.values() ?? []) {
      if (invoice.status !== "draft") continue;
      const date = fromDbDate(invoice.revenueDate ?? invoice.issueDate);
      const net = invoiceNet(invoice);

      rounds.push({
        ...terms,
        draft: true,
        allocations: reserve(net),
        date,
        due: fromDbDateOrNull(invoice.dueDate),
        net,
        total: invoice.total,
        item: { ...terms.item, date },
      });
    }
    for (const date of dates) {
      if (invoices?.has(date.slice(0, 7))) continue;
      const totals = totalsOn(row, date, rules, rounding);
      if (!totals) continue;
      rounds.push({
        ...terms,
        allocations: reserve(totals.amountExclusive),
        date,
        due: recurringInvoiceDueDate(date, row),
        net: totals.amountExclusive,
        total: totals.total,
        item: { ...terms.item, date },
      });
    }
    if (linked.length) {
      const needed = () =>
        linked.some((share) => {
          const deal = deals.get(share.dealId ?? "")!;
          return deal.recurringNet < (deal.outstanding ?? 0n);
        });
      for (const date of futureRounds(schedule, period.through, invoices)) {
        if (!needed()) break;
        const totals = totalsOn(row, date, rules, rounding);
        if (!totals || totals.amountExclusive <= 0n) break;
        reserve(totals.amountExclusive);
      }
    }
    if (row.frequency !== "monthly") continue;
    const inForce = (month: string) =>
      month >= schedule.startDate.slice(0, 7) &&
      (!schedule.endDate || month <= schedule.endDate.slice(0, 7));
    function matchRecurring(
      through: CalendarDate,
      { recurringInvoiceMonths, recurringInvoiceOverlap }: ReturnType<typeof matches>,
    ) {
      const match = recurring.find(
        (item) =>
          item.isActive &&
          item.frequency === "monthly" &&
          !item.countSeparately &&
          item.partnerId === partner.id &&
          item.amount > 0n &&
          !recurringInvoiceMonths.has(item.id) &&
          recurringOccurrences(item, { after: period.today, through }).some((date) => {
            const month = date.slice(0, 7);
            if (!inForce(month)) return false;
            return totalsOn(row, date, rules, rounding)?.total === item.amount;
          }),
      );
      if (!match) return;
      const months = new Set<string>();
      for (const date of recurringOccurrences(match, {
        after: period.today,
        through,
      })) {
        const month = date.slice(0, 7);
        if (inForce(month)) months.add(month);
      }
      recurringInvoiceMonths.set(match.id, months);
      recurringInvoiceOverlap.push(match.name);
    }
    matchRecurring(period.through, extended);
    if (period.tableThrough) matchRecurring(period.tableThrough, table);
  }
  return { rounds, table, extended };
}

export async function loadSalesOutlook(
  db: Db,
  period: Period,
  source: ReportSource,
  recurring: readonly CashflowRecurringItem[],
) {
  if ("$transaction" in db)
    return db.$transaction((tx) => readOutlook(tx, period, source, recurring), {
      isolationLevel: "RepeatableRead",
      timeout: 30000,
    });
  return readOutlook(db, period, source, recurring);
}

async function readOutlook(
  db: Db,
  period: Period,
  source: ReportSource,
  recurring: readonly CashflowRecurringItem[],
) {
  const company = await db.company.findFirst({
    orderBy: { createdAt: "asc" },
    select: featureColumns,
  });
  const features = enabledFeatures(company);
  const [data, rules, billing, partners] = await Promise.all([
    features.dealProfit ? readProfitSources(db, period.today) : null,
    loadTaxRules(db),
    loadBillingSettings(db),
    features.customers ? readPartners(db) : [],
  ]);
  const deals = data
    ? await readDeals(db, data, rules, billing, partners)
    : new Map<string, OutlookDeal>();
  const prospects = features.customers ? await readProspects(db, data, billing, partners) : [];
  const { rounds, table, extended } = features.invoicing
    ? await readRounds(db, period, rules, billing, data, deals, recurring)
    : {
        rounds: [],
        table: {
          recurringInvoiceMonths: new Map<string, Set<string>>(),
          recurringInvoiceOverlap: [],
        },
        extended: { recurringInvoiceMonths: new Map<string, Set<string>>() },
      };
  const account = (role: string) =>
    source.accounts.find((row) => row.isActive && row.planningRole === role)?.id ?? null;
  const canonicalPartners = new Map(partners.map((row) => [row.id, row.mergedIntoId ?? row.id]));
  const input = {
    ...period,
    deals: [...deals.values()],
    prospects,
    rounds,
    taxRules: rules,
    fiscalYears: source.fiscalYears,
    salesAccountId: account("sales"),
    costAccountId: account("other_expense"),
  };
  const outlook = buildSalesOutlook(input);
  const tableThrough = period.tableThrough;
  // Only newly visible linked rounds change the cost allocation and the undated cost.
  // All other movements can use the full calculation, clipping the two dates independently.
  let displayed = outlook;
  if (tableThrough) {
    const cutoff = tableThrough.slice(0, 7);
    const extraRounds = rounds.filter((round) => !round.draft && round.date > tableThrough);
    if (extraRounds.some((round) => round.allocations.length > 0)) {
      displayed = buildSalesOutlook({
        ...input,
        through: tableThrough,
        rounds: rounds.filter((round) => round.draft || round.date <= tableThrough),
      });
    } else {
      displayed = {
        ...outlook,
        sales: outlook.sales.filter((sale) => sale.month <= cutoff),
        costs: outlook.costs.filter((cost) => cost.month <= cutoff),
        movements: outlook.movements.flatMap((move) => {
          const profitMonth =
            move.profitMonth && move.profitMonth <= cutoff ? move.profitMonth : null;
          const cashMonth = move.cashMonth && move.cashMonth <= cutoff ? move.cashMonth : null;
          return profitMonth || cashMonth ? [{ ...move, profitMonth, cashMonth }] : [];
        }),
      };
    }
  }
  return {
    ...displayed,
    ...table,
    extended: period.tableThrough
      ? { ...outlook, recurringInvoiceMonths: extended.recurringInvoiceMonths }
      : null,
    canonicalPartners,
    hasProspects: prospects.length > 0,
  };
}
