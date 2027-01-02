import {
  computeInvoiceTotals,
  parseQuantity,
  parseUnitPrice,
  formatQuantity,
  dateParts,
  type CalendarDate,
  type InvoiceLineAmountInput,
} from "@niho-finance/ledger";
import { appendAuditLog, type Db } from "./audit";
import { fromDbDate, fromDbDateOrNull, todayInJapan } from "./dates";
import { loadTaxRules } from "./tax-rules";
import { SettingsError } from "./errors";
import {
  storedRates,
  partialBillingLines,
  insertInvoiceDraft,
  loadInvoiceDraftInput,
  lockInvoiceSources,
  orderHook,
} from "./invoices";
import { assertInvoiceBillingCapacity, loadBillingCapacity } from "./invoice-billing";
import type { ActorOptions } from "./journal";
import { invoiceDraftSchema, type InvoiceDocumentLineFormInput } from "./schemas/invoicing";
import { runInTransaction } from "./transaction";

const FULLY_BILLED = "選んだ書類にすでに上限までの請求書があるものが含まれています";

export async function createConsolidatedInvoice(
  db: Db,
  ids: readonly string[],
  options: ActorOptions & { today?: CalendarDate },
) {
  const today = options.today ?? todayInJapan();
  if (ids.length < 2 || ids.length > 50 || new Set(ids).size !== ids.length) {
    throw new SettingsError("合算する書類を 2〜50 通選んでください");
  }
  return runInTransaction(db, async (tx) => {
    await orderHook()?.lock(tx, { sourceIds: [...ids], orderId: null });
    const rows = await lockInvoiceSources(tx, ids);
    const first = rows[0];
    if (
      !first ||
      rows.some(
        ({ docType, status }) =>
          (docType !== "quote" && docType !== "delivery") ||
          (status !== "issued" && status !== "sent"),
      )
    ) {
      throw new SettingsError("発行済みの見積書か納品書を選んでください");
    }
    if (rows.some((row) => row.partnerId !== first.partnerId)) {
      throw new SettingsError("同じ取引先の書類を選んでください");
    }
    if (rows.some((row) => row.pricesIncludeTax !== first.pricesIncludeTax)) {
      throw new SettingsError("単価の税の扱いが同じ書類を選んでください");
    }
    const budgets = await loadBillingCapacity(tx, rows);
    const bases = rows.map((source) => ({
      source,
      amount: source.dealOrderId ? source.total : (budgets.get(source.id)?.remaining ?? 0n),
    }));
    if (bases.some(({ amount }) => amount === 0n)) throw new SettingsError(FULLY_BILLED);
    const selected = new Set(rows.map(({ id }) => id));
    if (
      rows.some(
        ({ docType, sourceInvoiceId }) =>
          docType === "delivery" && sourceInvoiceId && selected.has(sourceInvoiceId),
      )
    )
      throw new SettingsError("同じ見積書と納品書を同時に選べません");
    const hasPartial = bases.some(
      ({ amount, source }) => !source.dealOrderId && amount < source.total,
    );
    const orderIds = rows.flatMap((r) => (r.dealOrderId ? [r.dealOrderId] : []));
    const quantities = (await orderHook()?.quantities(tx, orderIds, "invoice")) ?? [];
    const remaining = new Map(quantities.map((r) => [r.id, parseQuantity(r.remaining) ?? 0n]));
    if (hasPartial && orderIds.length && !first.pricesIncludeTax)
      throw new SettingsError("単価の税の扱いが同じ書類を選んでください");

    const lines: InvoiceDocumentLineFormInput[] = [];
    let latest = fromDbDate(first.issueDate);
    let sourceTotal = 0n;
    const included: typeof bases = [];
    for (const { source: row, amount: limit } of bases) {
      let amount = limit;
      const draft = await loadInvoiceDraftInput(tx, row.id);
      if (!draft) throw new SettingsError("変換元の書類が見つかりません");
      const day = fromDbDate(row.issueDate);
      if (day > latest) latest = day;
      const heading = [row.number, row.title].filter(Boolean).join(" ").slice(0, 200);
      const start = lines.length;
      lines.push({ kind: "text", date: "", name: heading });
      if (row.dealOrderId) {
        const taken: InvoiceLineAmountInput[] = [];
        let partial = false;
        for (const line of draft.values.lines) {
          if (line.kind === "text") {
            lines.push({ kind: "text", date: line.date, name: line.name });
            continue;
          }
          if (!line.orderLineId) {
            partial = true;
            continue;
          }
          const limit = remaining.get(line.orderLineId) ?? 0n;
          const quantity = parseQuantity(line.quantity) ?? 0n;
          const take = quantity < limit ? quantity : limit;
          if (take < quantity) partial = true;
          if (take > 0n) {
            taken.push({
              quantity: take,
              unitPrice: parseUnitPrice(line.unitPrice)!,
              taxCategoryCode: line.taxCategoryCode,
            });
            remaining.set(line.orderLineId, limit - take);
            lines.push({
              ...line,
              kind: "amount",
              date: line.date || day,
              quantity: formatQuantity(take),
            });
          }
        }
        if (!taken.length) {
          lines.splice(start);
          continue;
        }
        if (partial)
          amount = computeInvoiceTotals(taken, {
            issueDate: day,
            revenueDate: fromDbDateOrNull(row.revenueDate),
            pricesIncludeTax: row.pricesIncludeTax,
            rounding: row.invoiceRounding,
            taxRules: await loadTaxRules(tx),
          }).total;
      } else if (hasPartial) {
        lines.push(...partialBillingLines(storedRates(row), amount, day));
      } else
        for (const line of draft.values.lines) {
          lines.push(
            line.kind === "text"
              ? { kind: "text", date: line.date, name: line.name }
              : { ...line, kind: "amount", date: line.date || day },
          );
        }
      sourceTotal += amount;
      included.push({ source: row, amount });
    }
    if (!included.length) throw new SettingsError(FULLY_BILLED);
    if (lines.length > 100)
      throw new SettingsError("区切りを含めて 100 行までの書類を選んでください");
    const { year, month } = dateParts(latest);
    const draft = await insertInvoiceDraft(
      tx,
      invoiceDraftSchema.parse({
        docType: "invoice",
        partnerId: first.partnerId,
        title: `${year}年${month}月分`,
        issueDate: today,
        dueDate: "",
        pricesIncludeTax: hasPartial || first.pricesIncludeTax,
        note: "",
        revenueAccountId: "",
        segmentId: "",
        sourceInvoiceId: "",
        lines,
      }),
      { ...options, fillMissingDueDate: true },
      null,
      undefined,
      included.map(({ source }) => source.id),
    );
    const stored = await tx.invoice.findUniqueOrThrow({ where: { id: draft.id } });
    await assertInvoiceBillingCapacity(tx, included, draft.total, undefined, stored);
    await tx.invoiceSource.createMany({
      data: included.map(({ source, amount }, position) => ({
        invoiceId: draft.id,
        sourceId: source.id,
        position,
        basisAmount: amount,
      })),
    });
    const difference = draft.total - sourceTotal;
    await appendAuditLog(tx, {
      actor: options.actor,
      entity: "invoice",
      entityId: draft.id,
      action: "invoice.consolidate",
      after: {
        sourceIds: included.map(({ source }) => source.id),
        sourceTotal,
        total: draft.total,
        difference,
      },
    });
    return { draft, difference };
  });
}
