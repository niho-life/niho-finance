// Requires features: deal-profit
import { z } from "zod";
import { LedgerValidationError, type CalendarDate } from "@niho-finance/ledger";
import type { ActorOptions } from "./actor-types";
import { changedFields, type Db } from "./audit";
import { fromDbDate, toDbDate, todayInJapan } from "./dates";
import { dealFeeAmount, dealFeeLineName, dealFeeState, parseDealFeeRate } from "./deal-fee-math";
import { attachDealTargets } from "./deal-links";
import { auditProfit, checkVersion, profitWrite } from "./deal-orders";
import { customerPartnerId, customerSelect, snapshot } from "./deal-profit";
import { sum } from "./deal-profit-math";
import { SettingsError } from "./errors";
import { features } from "./features";
import { newId } from "./ids";
import type { DealFee, DealFeeResult } from "./prisma";
import {
  fromText,
  idField,
  ok,
  optionalDate,
  optionalIdField,
  optionalText,
  positiveYen,
  problem,
  requiredDate,
  requiredText,
} from "./schema-fields";
import type { Tx } from "./transaction";

export { dealFeeAmount, dealFeeState, parseDealFeeRate } from "./deal-fee-math";

type Options = ActorOptions & { today?: CalendarDate };
const revision = z.coerce.number().int().nonnegative();
const setting = z.object({
  expectedRevision: revision.default(0),
  rate: fromText("料率", (text) => {
    const bp = parseDealFeeRate(text);
    return bp === null ? problem("料率は 0.01〜100% の範囲で小数 2 桁までにしてください") : ok(bp);
  }),
  baseName: requiredText("もとになる金額の名前"),
  itemName: requiredText("品名", 80).default("成果報酬"),
  startOn: requiredDate("始まりの日"),
  endOn: optionalDate("終わりの日"),
});
const resultFields = {
  occurredOn: requiredDate("成果の日"),
  label: optionalText("目印", 80),
  baseAmount: positiveYen("もとになる金額").refine(
    (n) => n <= 9223372036854775807n,
    "金額が大きすぎます",
  ),
};
const resultVersion = z.object({ id: idField("成果"), expectedRevision: revision });
const received = z.strictObject({
  from: requiredDate("開始日"),
  results: z
    .array(z.strictObject({ ...resultFields, externalId: requiredText("先方の番号", 200) }))
    .max(1000),
});
const invoice = { select: { id: true, status: true, number: true } } as const;
const newest = [{ occurredOn: "desc" }, { id: "desc" }] as const;

async function requireFee(tx: Tx, dealId: string) {
  const fee = await tx.dealFee.findFirst({ where: { dealId, deletedAt: null } });
  if (!fee) throw new SettingsError("成果報酬の料率を決めてください");
  return fee;
}

export function saveDealFee(db: Db, dealId: string, input: unknown, options: ActorOptions) {
  return profitWrite(db, dealId, options, async (tx, createdById) => {
    const { expectedRevision, rate, startOn, endOn, ...fields } = setting.parse(input);
    if (endOn && endOn < startOn)
      throw new SettingsError("終わりの日は始まりの日以後にしてください");
    const before = await tx.dealFee.findUnique({ where: { dealId } });
    checkVersion(before?.deletedAt ? null : before, expectedRevision);
    const data = {
      ...fields,
      rateBp: rate,
      startOn: toDbDate(startOn),
      endOn: endOn ? toDbDate(endOn) : null,
      deletedAt: null,
      deletedById: null,
      receivedAt: before?.deletedAt ? null : (before?.receivedAt ?? null),
    };
    if (before && !changedFields({ before, after: { ...before, ...data } }).length) return before;
    const row = before
      ? await tx.dealFee.update({
          where: { dealId },
          data: { ...data, revision: { increment: 1 } },
        })
      : await tx.dealFee.create({ data: { ...data, dealId, createdById } });
    await auditProfit(tx, options.actor, "deal_fee", dealId, before ?? undefined, row);
    return row;
  });
}

export function removeDealFee(db: Db, dealId: string, input: unknown, options: ActorOptions) {
  return profitWrite(db, dealId, options, async (tx, deletedById) => {
    const before = await requireFee(tx, dealId);
    checkVersion(before, setting.pick({ expectedRevision: true }).parse(input).expectedRevision);
    if (await tx.dealFeeResult.count({ where: { dealId, deletedAt: null } }))
      throw new SettingsError("成果があるため設定を削除できません");
    const row = await tx.dealFee.update({
      where: { dealId },
      data: { deletedAt: new Date(), deletedById, revision: { increment: 1 } },
    });
    await auditProfit(tx, options.actor, "deal_fee", dealId, before, row, "delete");
    return row;
  });
}

function inRange(fee: DealFee, date: Date) {
  return date >= fee.startOn && (!fee.endOn || date <= fee.endOn);
}

async function changeResult(
  tx: Tx,
  actor: string,
  before: DealFeeResult,
  data: Partial<DealFeeResult>,
  action = "update",
) {
  const row = await tx.dealFeeResult.update({
    where: { id: before.id },
    data: { ...data, revision: { increment: 1 } },
  });
  await auditProfit(tx, actor, "deal_fee_result", row.id, before, row, action);
  return row;
}

async function addResult(
  tx: Tx,
  actor: string,
  data: {
    dealId: string;
    createdById: string | null;
    externalId: string | null;
    occurredOn: Date;
    label: string | null;
    baseAmount: bigint;
  },
) {
  const row = await tx.dealFeeResult.create({ data: { ...data, id: newId() } });
  await auditProfit(tx, actor, "deal_fee_result", row.id, undefined, row);
  return row;
}

async function requireResult(tx: Tx, dealId: string, id: string, expectedRevision: number) {
  const row = await tx.dealFeeResult.findFirst({ where: { id, dealId, deletedAt: null } });
  if (!row) throw new SettingsError("成果が見つかりません");
  checkVersion(row, expectedRevision);
  return row;
}

export function saveDealFeeResult(db: Db, dealId: string, input: unknown, options: Options) {
  return profitWrite(db, dealId, options, async (tx, createdById) => {
    const fee = await requireFee(tx, dealId);
    const { id, expectedRevision, occurredOn, ...fields } = z
      .object({
        ...resultFields,
        id: optionalIdField("成果"),
        expectedRevision: revision.default(0),
      })
      .parse(input);
    const before = id ? await requireResult(tx, dealId, id, expectedRevision) : null;
    const data = { ...fields, occurredOn: toDbDate(occurredOn) };
    if (before?.externalId) throw new SettingsError("連携先で成果を変更してください");
    const changed =
      !before ||
      before.occurredOn.getTime() !== data.occurredOn.getTime() ||
      before.baseAmount !== data.baseAmount;
    if (changed && before?.invoiceId)
      throw new SettingsError("請求書が付いた成果の金額と日付は変更できません");
    if (
      changed &&
      (!inRange(fee, data.occurredOn) || occurredOn > (options.today ?? todayInJapan()))
    )
      throw new SettingsError("成果の日は設定の期間内で今日以前にしてください");
    if (before) {
      if (!changed && before.label === data.label) return before;
      return changeResult(tx, options.actor, before, data);
    }
    checkVersion(null, expectedRevision);
    return addResult(tx, options.actor, { ...data, dealId, createdById, externalId: null });
  });
}

export function deleteDealFeeResult(db: Db, dealId: string, input: unknown, options: ActorOptions) {
  return profitWrite(db, dealId, options, async (tx, deletedById) => {
    const { id, expectedRevision } = resultVersion.parse(input);
    const before = await requireResult(tx, dealId, id, expectedRevision);
    if (before.externalId) throw new SettingsError("連携先で成果を取り消してください");
    return changeResult(
      tx,
      options.actor,
      before,
      { deletedAt: new Date(), deletedById },
      "delete",
    );
  });
}

export function confirmDealFeeResult(
  db: Db,
  dealId: string,
  input: unknown,
  options: ActorOptions,
) {
  return profitWrite(db, dealId, options, async (tx) => {
    const fee = await requireFee(tx, dealId);
    const { id, expectedRevision } = resultVersion.parse(input);
    const before = await requireResult(tx, dealId, id, expectedRevision);
    const current = before.invoiceId
      ? await tx.invoice.findUnique({ where: { id: before.invoiceId }, select: invoice.select })
      : null;
    const { amount, appliedRateBp, reviewReason } = dealFeeState(
      { ...before, invoice: current },
      fee.rateBp,
    );
    if (!reviewReason) throw new SettingsError("確認が必要な成果を選んでください");
    return changeResult(
      tx,
      options.actor,
      before,
      { billedAmount: amount, billedRateBp: appliedRateBp },
      "confirm",
    );
  });
}

async function destination(db: Db, partnerId: string | null) {
  const company = await db.company.findFirst({
    orderBy: { createdAt: "asc" },
    select: { invoicingEnabled: true },
  });
  const createDraft = features.find((f) => f.draftInvoice)?.draftInvoice;
  if (!createDraft || !company?.invoicingEnabled) return { reason: "請求をオンにしてください" };
  if (!partnerId) return { reason: "顧客に有効な取引先をつないでください" };
  return { reason: null, partnerId, createDraft };
}

async function makeInvoice(
  tx: Tx,
  fee: DealFee,
  resultIds: string[] | "all",
  options: Options,
  automatic: boolean,
) {
  const { dealId } = fee;
  const rows = await tx.dealFeeResult.findMany({
    where: {
      dealId,
      deletedAt: null,
      cancelledAt: null,
      ...(automatic
        ? { externalId: { not: null }, draftedAt: null, invoiceId: null }
        : {
            OR: [{ invoiceId: null }, { invoice: { status: "void" } }],
            ...(resultIds === "all" ? {} : { id: { in: resultIds } }),
          }),
    },
    orderBy: [...newest],
  });
  if (automatic && !rows.length) return null;
  if (!rows.length || (resultIds !== "all" && rows.length !== resultIds.length))
    throw new SettingsError("未請求の成果を選び直してください");
  const deal = await tx.deal.findUniqueOrThrow({
    where: { id: dealId },
    select: { customer: customerSelect },
  });
  const target = await destination(tx, customerPartnerId(deal.customer));
  if (target.reason !== null) throw new SettingsError(target.reason);
  const revenueDate = fromDbDate(rows[0]!.occurredOn);
  const lines = rows.map((row) => ({
    date: fromDbDate(row.occurredOn),
    name: dealFeeLineName(fee, row),
    unitPrice: dealFeeAmount(row.baseAmount, fee.rateBp),
  }));
  const draft = await target.createDraft(
    tx,
    {
      partnerId: target.partnerId,
      title: `${fee.itemName}（${revenueDate.slice(0, 4)}年${Number(revenueDate.slice(5, 7))}月分）`,
      issueDate: options.today ?? todayInJapan(),
      revenueDate,
      lines,
    },
    options,
  );
  await attachDealTargets(tx, dealId, [{ kind: "invoice", id: draft.id }], options);
  const draftedAt = new Date();
  for (const [i, row] of rows.entries()) {
    await changeResult(
      tx,
      options.actor,
      row,
      {
        invoiceId: draft.id,
        draftedAt,
        billedAmount: lines[i]!.unitPrice,
        billedRateBp: fee.rateBp,
      },
      "invoice",
    );
  }
  return draft.id;
}

export function createDealFeeInvoice(
  db: Db,
  dealId: string,
  resultIds: string[] | "all",
  options: Options,
) {
  return profitWrite(db, dealId, options, async (tx) => {
    const fee = await requireFee(tx, dealId);
    const id = await makeInvoice(tx, fee, resultIds, options, false);
    if (!id) throw new SettingsError("未請求の成果を選び直してください");
    return id;
  });
}

async function tryInvoice(tx: Tx, fee: DealFee, options: Options) {
  // 下書きと案件への付け外しをまとめて戻す。
  await tx.$executeRaw`SAVEPOINT deal_fee_invoice`;
  let invoiceId: string | null = null;
  try {
    invoiceId = await makeInvoice(tx, fee, "all", options, true);
  } catch (error) {
    if (!(error instanceof SettingsError || error instanceof LedgerValidationError)) throw error;
    await tx.$executeRaw`ROLLBACK TO SAVEPOINT deal_fee_invoice`;
  }
  await tx.$executeRaw`RELEASE SAVEPOINT deal_fee_invoice`;
  return invoiceId;
}

export function receiveDealFeeResults(db: Db, dealId: string, input: unknown, options: Options) {
  return profitWrite(db, dealId, options, async (tx, createdById) => {
    const fee = await requireFee(tx, dealId);
    const { from, results } = received.parse(input);
    const today = options.today ?? todayInJapan();
    const ids = new Set(results.map((r) => r.externalId));
    if (ids.size !== results.length) throw new SettingsError("先方の番号が重複しています");
    if (from > today || results.some((r) => r.occurredOn < from || r.occurredOn > today))
      throw new SettingsError("成果の日は開始日から今日までにしてください");

    const existing = await tx.dealFeeResult.findMany({
      where: {
        dealId,
        deletedAt: null,
        externalId: { not: null },
        OR: [{ occurredOn: { gte: toDbDate(from) } }, { externalId: { in: [...ids] } }],
      },
    });
    const previous = new Map(existing.map((row) => [row.externalId!, row]));
    const counts = { added: 0, updated: 0, cancelled: 0, restored: 0, outOfRange: 0, unchanged: 0 };
    const now = new Date(Math.max(Date.now(), (fee.receivedAt?.getTime() ?? 0) + 1));
    for (const { externalId, occurredOn, ...fields } of results) {
      const data = { ...fields, occurredOn: toDbDate(occurredOn) };
      if (!inRange(fee, data.occurredOn)) {
        counts.outOfRange++;
        continue;
      }
      const before = previous.get(externalId);
      previous.delete(externalId);
      if (!before) {
        await addResult(tx, options.actor, { ...data, dealId, externalId, createdById });
        counts.added++;
      } else if (before.cancelledAt) {
        await changeResult(tx, options.actor, before, { ...data, cancelledAt: null }, "restore");
        counts.restored++;
      } else if (changedFields({ before, after: { ...before, ...data } }).length) {
        await changeResult(tx, options.actor, before, data);
        counts.updated++;
      } else counts.unchanged++;
    }
    for (const [externalId, before] of previous) {
      if (before.cancelledAt || (!ids.has(externalId) && fromDbDate(before.occurredOn) < from))
        continue;
      await changeResult(tx, options.actor, before, { cancelledAt: now }, "cancel");
      counts.cancelled++;
    }
    await tx.dealFee.update({ where: { dealId }, data: { receivedAt: now } });
    return { ...counts, invoiceId: await tryInvoice(tx, fee, { ...options, today }) };
  });
}

export function getDealFee(db: Db, dealId: string) {
  return snapshot(db, async (data, tx) => {
    const deal = data.deals.find((d) => d.id === dealId);
    if (!deal) return null;
    const setting = await tx.dealFee.findFirst({ where: { dealId, deletedAt: null } });
    if (!setting) return null;
    const rows = await tx.dealFeeResult.findMany({
      where: { dealId, deletedAt: null },
      include: { invoice },
      orderBy: [...newest],
    });
    const results = rows.map((row) => ({
      ...row,
      invoice: row.invoice?.status === "draft" ? { ...row.invoice, number: "下書き" } : row.invoice,
      ...dealFeeState(row, setting.rateBp),
    }));
    const unbilled = results.filter((r) => r.state === "unbilled");
    const partnerId = customerPartnerId(deal.customer);
    return {
      setting,
      results,
      partnerId,
      receivedAt: setting.receivedAt,
      total: sum(results.map((r) => r.amount)),
      unbilledCount: unbilled.length,
      unbilledTotal: sum(unbilled.map((r) => r.amount)),
      invoiceDisabledReason: (await destination(tx, partnerId)).reason,
    };
  });
}
