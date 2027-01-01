import { journalSummary } from "./trade-origin";
import { tradeOrigin } from "./trade-origin";
import { listDocumentPresets } from "./document-presets";
import { formatYenInput, type CalendarDate, type Money } from "@niho-finance/ledger";
import type { Db } from "./audit";
import { fromDbDate, todayInJapan } from "./dates";
import { postSimpleEntry } from "./entries";
import { SettingsError } from "./errors";
import { getInvoiceDetail, insertInvoiceDraft, lockInvoice } from "./invoices";
import type { ActorOptions } from "./journal";
import { booksEnabled } from "./company-features";
import { getManualOpenTrade, listManualOpenTrades } from "./manual-trades";
import { getPayableDetail, listPayables } from "./payables";
import { invoiceDraftSchema, simpleEntrySchema, type SimpleEntryFormInput } from "./schemas";
import { lockSettings, runInTransaction } from "./transaction";

export type PaymentNoticeSource = { kind: "document" | "manual"; id: string };

export async function listPaymentNoticeSources(db: Db, today = todayInJapan()) {
  const [documents, manual] = await Promise.all([
    listPayables(db, { status: "open", view: "due" }, 1, { today, pageSize: 500 }),
    listManualOpenTrades(db, "payable", { status: "open", today }),
  ]);
  return [
    ...documents.rows.flatMap((row) =>
      row.partnerId
        ? [
            {
              kind: "document" as const,
              id: row.documentId,
              partnerId: row.partnerId,
              partnerName: row.partnerName,
              title: row.title,
              due: row.dueDate,
              amount: row.remaining,
            },
          ]
        : [],
    ),
    ...manual.map((row) => ({
      kind: "manual" as const,
      id: row.id,
      partnerId: row.partnerId,
      partnerName: row.partner.name,
      title: tradeOrigin(row).title,
      due: fromDbDate(row.dueDate),
      amount: row.balance,
    })),
  ];
}

interface NoticeValues {
  partnerId: string;
  title: string;
  due: CalendarDate | null;
  gross: Money;
  withheld: Money;
}

export async function noticeValues(
  db: Db,
  source: PaymentNoticeSource,
  today: CalendarDate,
): Promise<NoticeValues> {
  if (source.kind === "manual") {
    const trade = await getManualOpenTrade(db, source.id);
    if (
      trade?.direction === "payable" &&
      !trade.cancelEntryId &&
      tradeOrigin(trade).active &&
      trade.balance > 0n
    ) {
      return {
        partnerId: trade.partnerId,
        title: tradeOrigin(trade).title,
        due: fromDbDate(trade.dueDate),
        gross: trade.balance,
        withheld: 0n,
      };
    }
  } else {
    const payable = await getPayableDetail(db, source.id, { today });
    if (
      payable?.partnerId &&
      (payable.state === "unpaid" || payable.state === "partial") &&
      payable.remaining > 0n
    ) {
      return {
        partnerId: payable.partnerId,
        title: payable.title,
        due: payable.dueDate,
        gross: payable.remaining,
        withheld: payable.withholding?.withheld ?? 0n,
      };
    }
  }
  throw new SettingsError("支払予定が見つかりません。支払予定を選び直してください");
}

function noticeInput(values: NoticeValues, today: CalendarDate) {
  return invoiceDraftSchema.parse({
    docType: "payment_notice",
    partnerId: values.partnerId,
    title: values.title,
    issueDate: today,
    dueDate: values.due ?? "",
    pricesIncludeTax: true,
    note: "",
    revenueAccountId: "",
    segmentId: "",
    sourceInvoiceId: "",
    lines: [
      {
        kind: "amount",
        name: values.title,
        date: "",
        quantity: "1",
        unit: "",
        unitPrice: formatYenInput(values.gross),
        taxCategoryCode: "sales_out",
      },
    ],
  });
}

export async function createPaymentNoticeDraft(
  db: Db,
  source: PaymentNoticeSource,
  options: ActorOptions & { today?: CalendarDate },
) {
  const today = options.today ?? todayInJapan();
  return runInTransaction(db, async (tx) => {
    const values = await noticeValues(tx, source, today);
    const note = (await listDocumentPresets(tx)).payment_notice?.note ?? null;
    return insertInvoiceDraft(tx, { ...noticeInput(values, today), note }, options, null, {
      kind: "notice",
      source,
      withheld: String(values.withheld),
    });
  });
}

export async function copyPaymentNoticeDraft(
  db: Db,
  id: string,
  options: ActorOptions & { today?: CalendarDate },
) {
  const today = options.today ?? todayInJapan();
  return runInTransaction(db, async (tx) => {
    const detail = await getInvoiceDetail(tx, id, { today });
    const supplier = detail?.supplierDetails;
    if (!detail || detail.docType !== "payment_notice" || supplier?.kind !== "notice") {
      throw new SettingsError("支払通知書が見つかりません");
    }
    const values = await noticeValues(tx, supplier.source, today);
    return insertInvoiceDraft(
      tx,
      {
        ...noticeInput({ ...values, title: detail.title ?? values.title }, today),
        note: detail.note,
      },
      options,
      null,
      { ...supplier, withheld: String(values.withheld) },
    );
  });
}

export async function listOrderPayments(db: Db, id: string) {
  return db.manualOpenTrade.findMany({
    where: {
      purchaseOrderId: id,
      cancelEntryId: null,
      voidedAt: null,
      journalEntry: { status: "posted" },
    },
    orderBy: [{ dueDate: "asc" }, { id: "asc" }],
    include: {
      journalEntry: { select: journalSummary },
    },
  });
}

export async function postPurchaseOrderPayable(
  db: Db,
  id: string,
  requestKey: string,
  input: SimpleEntryFormInput,
  options: ActorOptions,
) {
  const data = simpleEntrySchema.parse(input);
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "company");
    if (!(await booksEnabled(tx))) throw new SettingsError("受領請求書を証憑に登録してください");
    const order = await lockInvoice(tx, id);
    const existing = await tx.manualOpenTrade.findUnique({
      where: { purchaseOrderRequestKey: requestKey },
      select: { id: true, purchaseOrderId: true },
    });
    if (existing?.purchaseOrderId === id) return existing.id;
    if (order.docType !== "purchase_order" || order.status !== "sent") {
      throw new SettingsError("送付済みの発注書から支払予定を作ってください");
    }
    if (data.type !== "expense" || data.timing !== "later" || data.partnerId !== order.partnerId) {
      throw new SettingsError("発注先への支払予定を登録してください");
    }
    const booked = (await listOrderPayments(tx, id)).reduce((sum, row) => sum + row.amount, 0n);
    const amount = data.amount + data.detailLines.reduce((sum, row) => sum + row.amount, 0n);
    if (booked + amount > order.total) {
      throw new SettingsError("支払予定の合計が発注書の金額を超えています", { field: "amount" });
    }
    const result = await postSimpleEntry(tx, input, {
      ...options,
      purchaseOrder: { id, requestKey },
    });
    if (!result.openTradeId) throw new SettingsError("支払予定を登録できませんでした");
    return result.openTradeId;
  });
}
