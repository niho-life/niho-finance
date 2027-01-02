// Requires features: deal-profit
import type { ActorOptions } from "./actor-types";
import { appendAuditLog, type Db } from "./audit";
import { addDealLink, lockTargets, removeDealLink, targetOf } from "./deal-links";
import { orderedQuotes } from "./order-documents";
import { lockProfitWrite } from "./deal-orders";
import {
  billingEnabled,
  canReadBillingCustomer,
  customerSelect,
  customerPartnerId,
  readProfitSources,
  snapshot,
  type ProfitTarget,
} from "./deal-profit";
import { allocate, entryAmounts, type Split } from "./deal-profit-math";
import { RevisionConflict, SettingsError } from "./errors";
import { lockSettings, runInTransaction, type Tx } from "./transaction";

import type {
  DocumentDeal,
  DocumentDealInput,
  DealTarget,
  SaveDealInput,
} from "./document-deal-types";
export type {
  DocumentDeal,
  DocumentDealInput,
  DealTarget,
  SaveDealInput,
} from "./document-deal-types";

type Sources = Awaited<ReturnType<typeof readProfitSources>>;

export function linkCustomerPartner(
  db: Db,
  source: string | { customerId: string; expectedRevision: number },
  partnerId: string | null,
  options: ActorOptions,
) {
  return runInTransaction(db, async (tx) => {
    // 顧客 → 案件・粗利 → 取引先の順でロックする。
    const dealId = typeof source === "string" ? source : "";
    if (typeof source === "string") {
      if (!dealId || !partnerId) throw new SettingsError("案件と取引先を選んでください");
      await tx.$queryRaw`SELECT c.id FROM customer c JOIN deal d ON d.customer_id = c.id WHERE d.id = ${dealId} FOR UPDATE OF c`;
    } else {
      await tx.$queryRaw`SELECT id FROM customer WHERE id = ${source.customerId} FOR UPDATE`;
    }
    await lockProfitWrite(tx, dealId, options);
    if (!(await billingEnabled(tx))) throw new SettingsError("請求をオンにしてください");
    await lockSettings(tx, "partners");
    const customerId =
      typeof source === "string"
        ? (await tx.deal.findUniqueOrThrow({ where: { id: dealId }, select: { customerId: true } }))
            .customerId
        : source.customerId;
    const customer = await tx.customer.findFirst({ where: { id: customerId, deletedAt: null } });
    if (!customer || !canReadBillingCustomer(customer))
      throw new SettingsError("顧客が見つかりません");
    if (typeof source !== "string" && customer.revision !== source.expectedRevision)
      throw new RevisionConflict("画面を読み込み直してください");
    if (partnerId) {
      const partner = await tx.partner.findFirst({
        where: { id: partnerId, isActive: true, mergedIntoId: null },
        select: { id: true },
      });
      if (!partner) throw new SettingsError("取引先を選び直してください");
      const other = await tx.customer.findFirst({
        where: {
          id: { not: customerId },
          deletedAt: null,
          partner: { is: { OR: [{ id: partnerId }, { mergedIntoId: partnerId }] } },
        },
        select: { name: true },
      });
      if (other) throw new SettingsError(`この取引先は、顧客「${other.name}」とつながっています`);
    }
    if (customer.partnerId === partnerId) return;
    await tx.customer.update({
      where: { id: customerId },
      data: { partnerId, revision: { increment: 1 } },
    });
    await appendAuditLog(tx, {
      actor: options.actor,
      entity: "customer",
      entityId: customerId,
      action: "customer.partner",
      before: { partnerId: customer.partnerId },
      after: { partnerId },
    });
  });
}

async function recipientCustomer(tx: Db, partnerId: string) {
  if (!(await billingEnabled(tx))) return null;
  const partner = await tx.partner.findUnique({
    where: { id: partnerId },
    select: { mergedIntoId: true },
  });
  const id = partner?.mergedIntoId ?? partnerId;
  const customer = await tx.customer.findFirst({
    where: { deletedAt: null, partner: { is: { OR: [{ id }, { mergedIntoId: id }] } } },
  });
  return customer && canReadBillingCustomer(customer)
    ? { id: customer.id, name: customer.name }
    : null;
}

function name(target: ProfitTarget) {
  return target.label + " " + (target.number || target.title);
}
function sourceOf(data: Sources, target: ProfitTarget) {
  const invoice = data.byInvoice.get(target.id);
  if (!invoice) return;
  const id = invoice.sourceInvoiceId ?? invoice.recurringInvoiceId;
  return id ? data.targets.get(id) : undefined;
}
function fullDeal(split: Split) {
  return split.shares.length === 1 ? (split.shares[0]!.dealId ?? "") : "";
}
function titles(data: Sources, split: Split) {
  return split.shares.flatMap((s) => data.deals.find((d) => d.id === s.dealId)?.title ?? []);
}
function optionsFor(data: Sources, keep: Set<string>) {
  return data.deals
    .filter(
      (d) =>
        keep.has(d.id) ||
        (d.stage.kind !== "lost" && (!d.dealPlan?.completedOn || d.dealPlan.deletedAt)),
    )
    .map((d) => ({
      id: d.id,
      title: d.title,
      customer: d.customer.name,
      partnerId: customerPartnerId(d.customer),
    }))
    .sort(
      (a, b) =>
        a.customer.localeCompare(b.customer, "ja") ||
        a.title.localeCompare(b.title, "ja") ||
        a.id.localeCompare(b.id),
    );
}

function availableOrders(data: Sources) {
  return [...data.targets.values()]
    .filter((t) => t.kind === "invoice" && t.purchase && t.listed && t.remaining > 0n)
    .map((t) => ({
      id: t.id,
      title: t.title,
      remaining: t.remaining,
      partnerId: t.party?.id ?? null,
      dealIds: t.split.shares.map((s) => s.dealId),
    }));
}

export async function loadDocumentDeal(db: Db, input: DocumentDealInput): Promise<DocumentDeal> {
  if ("customerId" in input) {
    const empty = { options: [], value: "", inherited: null, split: null };
    if (!(await billingEnabled(db))) return empty;
    const customer = await db.customer.findFirst({
      where: { id: input.customerId, deletedAt: null },
      include: { partner: customerSelect.select.partner },
    });
    if (!customer || !canReadBillingCustomer(customer)) return empty;
    const deal = await loadDocumentDeal(db, {});
    return { ...deal, partnerId: customerPartnerId(customer) };
  }
  return snapshot(
    db,
    (data) => {
      const copy = "copy" in input;
      const from = "from" in input;
      const id = copy ? input.copy : from ? input.from : "id" in input ? input.id : "";
      const target = data.targets.get(id);
      const marks = target?.marks ?? [];
      const keep = new Set<string>();
      for (const share of target?.split.shares ?? []) if (share.dealId) keep.add(share.dealId);
      if ("dealId" in input) keep.add(input.dealId);
      const options = optionsFor(data, keep);
      const selected = "dealId" in input ? options.find((d) => d.id === input.dealId) : undefined;
      const value =
        selected?.id ??
        (copy && target
          ? fullDeal(target.split)
          : from
            ? ""
            : (marks.find((m) => m.amount === null)?.dealId ?? ""));
      const split =
        copy && target && !value && keep.size
          ? options.filter((d) => keep.has(d.id))
          : !from && marks.some((m) => m.amount !== null)
            ? options.filter((d) => marks.some((m) => m.dealId === d.id))
            : null;
      const source = from ? target : !copy && !value && target ? sourceOf(data, target) : undefined;
      const order = data.byInvoice.get(id)?.dealOrder;
      const inherited =
        order && !copy && !value
          ? {
              source: "受注 " + order.title,
              deals: options.filter((d) => d.id === order.dealId).map((d) => d.title),
            }
          : source && titles(data, source.split).length
            ? { source: name(source), deals: titles(data, source.split) }
            : null;
      return {
        options,
        ...("orders" in input && input.orders && { orders: availableOrders(data) }),
        value,
        inherited,
        split,
        ...(selected && { title: selected.title, partnerId: selected.partnerId }),
      };
    },
    [],
    !("orders" in input && input.orders),
  );
}

export function saveWithDeal<T extends { id: string }>(
  db: Db,
  run: (tx: Tx) => Promise<T>,
  input: SaveDealInput,
  options: ActorOptions,
) {
  const { kind, dealId, copiedFrom } = input;
  return runInTransaction(db, async (tx) => {
    const copy = dealId === undefined;
    if (kind === "journal" && !dealId) return run(tx);
    if (copy && !copiedFrom) return run(tx);
    const userId = await lockProfitWrite(tx, dealId ?? "", options, copy ? "copy" : undefined);
    const result = await run(tx);
    if (!userId) return result;
    const ref = {
      kind,
      id: result.id,
      amount: null,
      purchaseOrderId: input.purchaseOrderId ?? null,
    };
    await lockTargets(tx, [ref]);
    const data = await readProfitSources(
      tx,
      undefined,
      kind === "journal" ? [result.id] : [],
      kind !== "journal",
    );
    if (kind === "journal") {
      const entry = data.entries.find((e) => e.id === result.id);
      const amounts = entry && entryAmounts(entry.fiscalYear, entry.lines);
      if (!amounts?.hasSales && !amounts?.hasCost)
        throw new SettingsError("売上か費用の取引にだけ案件を付けられます");
      await addDealLink(tx, data, targetOf(data, ref), dealId!, ref, options.actor, userId);
      return result;
    }
    const target = data.targets.get(result.id);
    const source = copy && copiedFrom ? data.targets.get(copiedFrom) : undefined;
    if (copy && (!source || !source.split.shares.some((s) => s.dealId) || !target?.candidate))
      return result;
    // 定期請求に付けられる案件は 1 つ。分かれた請求書から作るときは、付けずに選んでもらう。
    if (copy && kind === "recurring" && source && !fullDeal(source.split)) return result;
    if (!copy && !dealId && !target?.marks.length) return result;
    const current = targetOf(data, ref);
    if (current.marks.some((m) => m.amount !== null))
      throw new SettingsError("額を分けた案件は、案件の収支で直してください");
    const next = source ? fullDeal(source.split) : dealId;
    if (next && current.marks[0]?.dealId === next) return result;
    for (const mark of current.marks) await removeDealLink(tx, mark, options.actor, userId);
    current.marks = [];
    if (next) await addDealLink(tx, data, current, next, ref, options.actor, userId);
    else if (source) {
      for (const { dealId, amount } of allocate(current.basis, source.split.shares)) {
        if (dealId && amount > 0n)
          await addDealLink(tx, data, current, dealId, { ...ref, amount }, options.actor, userId);
      }
    }
    return result;
  });
}

export function getTargetDeals(db: Db, ref: DealTarget) {
  return snapshot(
    db,
    async (data, tx) => {
      const id = ref.kind === "journal" ? data.root(ref.id) : ref.id;
      const viaId = ref.kind === "journal" ? data.via.get(id) : undefined;
      const target = data.targets.get(viaId ?? id);
      if (!target || (!viaId && target.kind !== ref.kind)) return null;
      if (ref.kind === "journal") {
        const entry = data.entries.find((e) => e.id === ref.id);
        if (!entry) return null;
        const { hasSales, hasCost } = entryAmounts(entry.fiscalYear, entry.lines);
        if (!hasSales && !hasCost) return null;
      }
      const source = sourceOf(data, target);
      const order = data.byInvoice.get(target.id)?.dealOrder;
      const combined =
        data.byInvoice
          .get(target.id)
          ?.consolidationSources.flatMap(({ sourceId }) => data.targets.get(sourceId) ?? []) ?? [];
      const keep = new Set(target.split.shares.flatMap((s) => s.dealId ?? []));
      const options = optionsFor(data, keep);
      const journal = viaId ? data.targets.get(id) : undefined;
      const basis = journal?.purchase ? journal.basis : target.basis;
      const deals = allocate(basis, target.split.shares).flatMap(({ dealId, amount }) => {
        const deal = options.find((d) => d.id === dealId);
        if (!deal) return [];
        const mark = target.marks.find((m) => m.dealId === dealId);
        return [
          {
            ...deal,
            amount,
            linkId: mark?.id,
            markedAmount: mark?.amount,
            source: mark
              ? null
              : order
                ? "受注 " + order.title
                : source
                  ? name(source)
                  : combined
                      .filter((t) => t.split.shares.some((s) => s.dealId === dealId))
                      .map(name)
                      .join("、") || null,
          },
        ];
      });
      const orders =
        ref.kind === "journal" && data.receivedBills.has(id) && target.purchase
          ? availableOrders(data).filter((o) => o.partnerId === (target.party?.id ?? null))
          : [];
      const quoteDealId =
        target.quote && !(await orderedQuotes(tx, false)).has(target.id)
          ? fullDeal(target.split)
          : "";
      return {
        deals,
        options,
        orders,
        quoteDealId,
        recipient:
          ref.kind === "invoice" &&
          data.byInvoice.get(ref.id)?.docType === "invoice" &&
          target.party
            ? await recipientCustomer(tx, target.party.id)
            : null,
        title: target.title,
        basis,
        exempt: journal?.exempt ?? target.exempt ?? data.exempt,
        candidate: !viaId && target.candidate,
        blocked: journal?.blocked ?? target.blocked ?? null,
        mixed: journal?.mixed ?? target.mixed ?? false,
        needsReview: target.split.needsReview,
        via: viaId ? { invoiceId: viaId, label: target.label } : null,
        partnerId: target.party?.id ?? null,
      };
    },
    ref.kind === "journal" ? [ref.id] : [],
    ref.kind !== "journal",
  );
}
