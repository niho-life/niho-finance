// Requires features: deal-profit
import { z } from "zod";
import type { Db } from "./audit";
import type { ActorOptions } from "./actor-types";
import { SettingsError } from "./errors";
import { idField, optionalIdField, positiveYen } from "./schema-fields";
import { newId } from "./ids";
import { lockSettings, type Tx } from "./transaction";
import { readProfitSources, type ProfitTarget } from "./deal-profit";
import { auditProfit, profitWrite } from "./deal-orders";
import { sum } from "./deal-profit-math";
import type { DealLink } from "./prisma";

const optionalAmount = z.preprocess(
  (v) => (v === "" || v === undefined ? null : v),
  positiveYen("金額").nullable(),
);
const targetSchema = z.object({
  kind: z.enum(["journal", "invoice", "recurring"]),
  id: idField("対象"),
  amount: optionalAmount,
  purchaseOrderId: optionalIdField("発注書"),
});
type Target = z.output<typeof targetSchema>;
type Sources = Awaited<ReturnType<typeof readProfitSources>>;

export async function lockTargets(tx: Tx, targets: Target[]) {
  const byKind = (kind: Target["kind"]) => targets.filter((t) => t.kind === kind).map((t) => t.id);
  const invoices = [
    ...byKind("invoice"),
    ...targets.flatMap((t) => (t.purchaseOrderId ? [t.purchaseOrderId] : [])),
  ];
  const recurring = byKind("recurring");
  const entries = byKind("journal");
  if (invoices.length)
    await tx.$queryRaw`SELECT id FROM invoice WHERE id=ANY(${invoices}::text[]) ORDER BY id FOR UPDATE`;
  if (recurring.length)
    await tx.$queryRaw`SELECT id FROM recurring_invoice WHERE id=ANY(${recurring}::text[]) ORDER BY id FOR UPDATE`;
  if (entries.length)
    await tx.$queryRaw`SELECT id FROM journal_entry WHERE id=ANY(${entries}::text[]) ORDER BY id FOR UPDATE`;
}

export function targetOf(data: Sources, input: Target) {
  const target = data.targets.get(input.kind === "journal" ? data.root(input.id) : input.id);
  if (target?.blocked) throw new SettingsError(target.blocked);
  if (!target || target.kind !== input.kind || !target.candidate)
    throw new SettingsError("付ける対象を選び直してください");
  return target;
}
function checkAllocation(
  target: ProfitTarget,
  dealId: string,
  amount: bigint | null,
  others: DealLink[],
) {
  if (others.some((l) => l.dealId === dealId))
    throw new SettingsError("この案件にはすでに付いています");
  if (others.some((l) => l.amount === null) || (amount === null && others.length))
    throw new SettingsError("全額を付けた対象は重ねて付けられません");
  if (amount === null) return;
  if (target.mixed || target.kind === "recurring")
    throw new SettingsError("この対象は全額で付けてください");
  if (sum(others.map((l) => l.amount!)) + amount > target.basis)
    throw new SettingsError("合計が対象の金額を超えています");
}
export async function addDealLink(
  tx: Tx,
  data: Sources,
  target: ProfitTarget,
  dealId: string,
  input: Target,
  actor: string,
  createdById: string | null,
  divided = false,
) {
  checkAllocation(target, dealId, input.amount, target.marks);
  if (target.marks.some((m) => m.basisAmount !== target.basis))
    throw new SettingsError("金額が変わりました。分け直してください");
  const purchase = input.purchaseOrderId;
  // 分けた先は、同じ受領請求書なので発注書も同じ。選び直していないので確かめない。
  if (purchase && !divided) {
    const order = data.targets.get(purchase);
    if (
      target.kind !== "journal" ||
      !target.purchase ||
      !order?.purchase ||
      order.kind !== "invoice" ||
      !order.listed ||
      !order.split.shares.some((s) => s.dealId === dealId)
    )
      throw new SettingsError("この案件の送付済みの発注書を選んでください");
  }
  const row = await tx.dealLink.create({
    data: {
      id: newId(),
      dealId,
      createdById,
      amount: input.amount,
      basisAmount: input.amount === null ? null : target.basis,
      invoiceId: target.kind === "invoice" ? target.id : null,
      recurringInvoiceId: target.kind === "recurring" ? target.id : null,
      journalEntryId: target.kind === "journal" ? target.id : null,
      purchaseOrderId: purchase,
    },
  });
  target.marks.push(row);
  await auditProfit(tx, actor, "deal_link", row.id, undefined, row);
  return row;
}

export function attachDealTargets(db: Db, dealId: string, input: unknown, options: ActorOptions) {
  return profitWrite(db, dealId, options, async (tx, userId) => {
    const targets = z
      .array(targetSchema)
      .min(1, "付ける対象を選んでください")
      .max(100, "一度に付けられるのは 100 件までです")
      .parse(input);
    await lockTargets(tx, targets);
    const data = await readProfitSources(
      tx,
      undefined,
      targets.filter((t) => t.kind === "journal").map((t) => t.id),
    );
    const rows = [];
    for (const target of targets) {
      rows.push(
        await addDealLink(tx, data, targetOf(data, target), dealId, target, options.actor, userId),
      );
    }
    return rows;
  });
}
export async function removeDealLink(
  tx: Tx,
  link: DealLink,
  actor: string,
  deletedById: string | null,
) {
  const row = await tx.dealLink.update({
    where: { id: link.id },
    data: { deletedAt: new Date(), deletedById },
  });
  await auditProfit(tx, actor, "deal_link", link.id, link, row, "delete");
}
async function currentLink(tx: Tx, dealId: string, id: string) {
  const link = await tx.dealLink.findFirst({ where: { id, dealId, deletedAt: null } });
  if (!link) throw new SettingsError("画面を読み込み直してください");
  const target = targetSchema.parse({
    kind: link.invoiceId ? "invoice" : link.journalEntryId ? "journal" : "recurring",
    id: link.invoiceId ?? link.journalEntryId ?? link.recurringInvoiceId,
    purchaseOrderId: link.purchaseOrderId,
  });
  await lockTargets(tx, [target]);
  return { link, target };
}

export function detachDealTarget(db: Db, dealId: string, id: string, options: ActorOptions) {
  return profitWrite(db, dealId, options, async (tx, userId) => {
    const { link } = await currentLink(tx, dealId, id);
    await removeDealLink(tx, link, options.actor, userId);
  });
}

export function divideDealTarget(db: Db, dealId: string, input: unknown, options: ActorOptions) {
  return profitWrite(db, dealId, options, async (tx, userId) => {
    const { id, amount, otherDealId, otherAmount } = z
      .object({
        id: idField("対象"),
        amount: positiveYen("この案件の額"),
        otherDealId: optionalIdField("分ける案件"),
        otherAmount: optionalAmount,
      })
      .parse(input);
    const { target: ref } = await currentLink(tx, dealId, id);
    const data = await readProfitSources(tx);
    const target = targetOf(data, ref);
    const others = target.marks.filter((l) => l.id !== id);
    checkAllocation(target, dealId, amount, others);
    if (!!otherDealId !== !!otherAmount)
      throw new SettingsError("分ける案件と金額を入力してください");
    if (otherDealId && !data.deals.some((d) => d.id === otherDealId))
      throw new SettingsError("分ける案件を選び直してください");
    // 分け直すときは、同じ対象の全員で新しい基準額を共有する。
    for (const mark of target.marks) {
      const next = mark.id === id ? amount : mark.amount;
      if (next === mark.amount && mark.basisAmount === target.basis) continue;
      const row = await tx.dealLink.update({
        where: { id: mark.id },
        data: { amount: next, basisAmount: target.basis },
      });
      await auditProfit(tx, options.actor, "deal_link", row.id, mark, row);
      Object.assign(mark, row);
    }
    if (otherDealId)
      await addDealLink(
        tx,
        data,
        target,
        otherDealId,
        { ...ref, amount: otherAmount },
        options.actor,
        userId,
        true,
      );
  });
}

export async function restoreProfitLinks(
  tx: Tx,
  change: { dealId?: string; customerId?: string; actor: string; userId: string },
) {
  await lockSettings(tx, "dealProfit");
  const restored = await tx.dealLink.findMany({
    where: {
      deletedAt: null,
      deal: {
        deletedAt: null,
        ...(change.dealId ? { id: change.dealId } : { customerId: change.customerId }),
      },
    },
  });
  if (!restored.length) return;
  const data = await readProfitSources(tx);
  const ids = new Set(restored.map((l) => l.id));
  for (const target of data.targets.values()) {
    const kept = target.marks.filter((l) => !ids.has(l.id));
    for (const link of target.marks.filter((l) => ids.has(l.id))) {
      const conflict =
        kept.some((l) => l.dealId === link.dealId || l.amount === null || link.amount === null) ||
        (kept.length > 0 && sum([...kept, link].map((l) => l.amount ?? 0n)) > target.basis);
      if (conflict) await removeDealLink(tx, link, change.actor, change.userId);
      else kept.push(link);
    }
  }
}
