import { Prisma, type PrismaClient } from "@prisma/client";
import { appendAuditLog, toAuditJson } from "./audit";
import { linkDocument } from "./documents";
import { newId } from "./ids";
import { SettingsError } from "./errors";
import {
  nihoAppAccountingPageSchema,
  type NihoAppAccountingItem,
  type NihoAppAccountingPage,
} from "./niho-app-accounting-contract";
import { reopenWalletTransaction } from "./statements";

const IMPORTER = "niho_app";
const JAPAN_OFFSET_MS = 9 * 60 * 60 * 1000;
const NIHO_APP_LOCK = 9222713;
const SOURCE_CANCELLATION = "NIHO アプリで取消または対象外になりました";
const IMPORTED_ID_PREFIX = `[${JSON.stringify(IMPORTER)},`;

type Tx = Prisma.TransactionClient;
type ActiveItem = Extract<NihoAppAccountingItem, { status: "UPSERT" }>;
type SourceKey = { spotId: string; sourceKind: string; sourceId: string };
type PageCounts = {
  importedCount: number;
  duplicateCount: number;
  correctionCount: number;
  unmatchedStripeCount: number;
};

export function emptyNihoAppAccountingCounts(): PageCounts {
  return { importedCount: 0, duplicateCount: 0, correctionCount: 0, unmatchedStripeCount: 0 };
}

function paymentMethod(item: ActiveItem) {
  if (item.kind && item.stripe) return "STRIPE";
  return item.paymentMethod;
}

function sourceKey(spotId: string, item: NihoAppAccountingItem): SourceKey {
  return { spotId, sourceKind: item.kind ?? "MANUAL", sourceId: item.id };
}

function jstDate(instant: Date) {
  const shifted = new Date(instant.getTime() + JAPAN_OFFSET_MS);
  return new Date(`${shifted.toISOString().slice(0, 10)}T00:00:00Z`);
}

function cashLine(item: ActiveItem, key: SourceKey, walletId: string, batchId: string | null) {
  if (item.amountYen === null) throw new Error("取込対象の金額がありません");
  const direction = !item.kind && item.type === "EXPENSE" ? -1n : 1n;
  const occurredAt = new Date(item.occurredAt);
  const taxConfirmed = item.kind ? item.tax !== null : item.taxTreatment !== null;
  return {
    walletId,
    importBatchId: batchId,
    externalId: JSON.stringify([IMPORTER, key.sourceKind, key.sourceId, item.number]),
    occurredAt,
    txnDate: jstDate(occurredAt),
    amount: BigInt(item.amountYen) * direction,
    descriptionRaw: (!item.kind && item.description) || item.categoryName || "NIHO アプリの取引",
    counterpartyRaw: !item.kind ? item.counterpartyName : null,
    category: item.categoryKey,
    nihoAppCategoryKey: taxConfirmed ? item.categoryKey : null,
    nihoAppCategoryName: taxConfirmed ? item.categoryName : null,
    raw: toAuditJson({
      importer: IMPORTER,
      direction: !item.kind && item.type === "EXPENSE" ? "purchase" : "sales",
      categoryKey: item.categoryKey,
      tax: item.kind
        ? item.tax
        : {
            treatment: item.taxTreatment,
            amountYen: item.taxAmountYen,
            qualifiedInvoiceNumber: item.qualifiedInvoiceNumber,
          },
    }),
  };
}

async function stripeTransaction(tx: Tx, walletId: string, item: ActiveItem) {
  if (!item.kind || !item.stripe) return null;
  const { chargeId, paymentIntentId, refundId, invoiceId } = item.stripe;
  const refs: Prisma.WalletTransactionWhereInput[] = [];
  if (item.kind === "BILLING_REFUND" && refundId)
    refs.push({ raw: { path: ["source"], equals: refundId } });
  if (item.kind === "BILLING_SALE") {
    if (chargeId) refs.push({ raw: { path: ["source"], equals: chargeId } });
    else if (paymentIntentId)
      refs.push({ raw: { path: ["sourcePaymentIntentId"], equals: paymentIntentId } });
    else if (invoiceId) refs.push({ raw: { path: ["sourceInvoiceId"], equals: invoiceId } });
  }
  if (refs.length === 0) return null;
  const rows = await tx.walletTransaction.findMany({ where: { walletId, OR: refs }, take: 2 });
  return rows.length === 1 ? rows[0]! : null;
}

async function stripeHints(tx: Tx, walletTransactionId: string) {
  const records = await tx.nihoAppAccountingRecord.findMany({
    where: { walletTransactionId, sourceKind: { in: ["BILLING_SALE", "BILLING_REFUND"] } },
    select: { sourceId: true, current: true },
    orderBy: { sourceId: "asc" },
  });
  const hints = records.flatMap(({ sourceId, current }) => {
    if (
      !current ||
      typeof current !== "object" ||
      Array.isArray(current) ||
      current.status !== "UPSERT"
    )
      return [];
    return [
      {
        sourceId,
        categoryKey: current.categoryKey,
        categoryName: current.categoryName,
        tax: current.tax,
      },
    ];
  });
  const first = hints[0];
  const firstTax = first && JSON.stringify(first.tax);
  const confirmed =
    first &&
    typeof first.categoryKey === "string" &&
    typeof first.categoryName === "string" &&
    first.tax !== null &&
    typeof first.tax === "object" &&
    hints.every(
      (hint) => hint.categoryKey === first.categoryKey && JSON.stringify(hint.tax) === firstTax,
    );
  await tx.$executeRaw`
    UPDATE "wallet_transaction"
    SET raw = jsonb_set(COALESCE(raw, '{}'::jsonb), '{nihoAppAccounting}', ${JSON.stringify(hints)}::jsonb, true),
        niho_app_category_key = ${confirmed ? first.categoryKey : null},
        niho_app_category_name = ${confirmed ? first.categoryName : null}
    WHERE id = ${walletTransactionId}
  `;
}

async function reconcileStripeHints(tx: Tx, spotId: string, walletId: string) {
  const matches = await tx.$queryRaw<
    Array<{
      sourceKind: string;
      sourceId: string;
      walletTransactionId: string;
    }>
  >`
    SELECT record.source_kind AS "sourceKind", record.source_id AS "sourceId",
           min(line.id) AS "walletTransactionId"
    FROM niho_app_accounting_record record
    JOIN wallet_transaction line ON line.wallet_id = ${walletId}
      AND (
        (record.source_kind = 'BILLING_REFUND'
          AND line.raw->>'source' = record.current->'stripe'->>'refundId')
        OR (record.source_kind = 'BILLING_SALE' AND (
          line.raw->>'source' = record.current->'stripe'->>'chargeId'
          OR ((record.current->'stripe'->>'chargeId') IS NULL
            AND line.raw->>'sourcePaymentIntentId' = record.current->'stripe'->>'paymentIntentId')
          OR ((record.current->'stripe'->>'chargeId') IS NULL
            AND (record.current->'stripe'->>'paymentIntentId') IS NULL
            AND line.raw->>'sourceInvoiceId' = record.current->'stripe'->>'invoiceId')
        ))
      )
    WHERE record.spot_id = ${spotId} AND record.wallet_transaction_id IS NULL
      AND record.current->>'status' = 'UPSERT'
    GROUP BY record.source_kind, record.source_id
    HAVING count(*) = 1
    ORDER BY record.source_kind, record.source_id
    LIMIT 500
  `;
  for (const { sourceKind, sourceId, walletTransactionId } of matches) {
    await tx.nihoAppAccountingRecord.update({
      where: { spotId_sourceKind_sourceId: { spotId, sourceKind, sourceId } },
      data: { walletTransactionId },
    });
  }
  for (const id of new Set(matches.map(({ walletTransactionId }) => walletTransactionId))) {
    await stripeHints(tx, id);
  }
  return matches.length;
}

export async function listNihoAppAccountingSpots(db: PrismaClient, walletId?: string) {
  return db.nihoAppAccountingSpot.findMany({
    where: { wallets: { some: { walletId, wallet: { isActive: true } } } },
    include: {
      wallets: { where: { wallet: { isActive: true } }, orderBy: { paymentMethod: "asc" } },
    },
    orderBy: { spotId: "asc" },
  });
}

export async function startNihoAppAccountingBatch(
  db: PrismaClient,
  walletId: string,
  actor: string,
) {
  return db.importBatch.create({
    data: { id: newId(), walletId, source: "api", importer: IMPORTER, executedBy: actor },
    select: { id: true },
  });
}

export async function finishNihoAppAccountingBatch(
  db: PrismaClient,
  batchId: string,
  counts: PageCounts,
  error: string | null,
) {
  const { importedCount, duplicateCount, correctionCount, unmatchedStripeCount } = counts;
  const warnings = [
    ...(correctionCount ? [`登録済みの記録 ${correctionCount} 件に訂正または取消があります`] : []),
    ...(unmatchedStripeCount ? [`Stripe の照合待ち ${unmatchedStripeCount} 件があります`] : []),
  ];
  return db.importBatch.update({
    where: { id: batchId },
    data: {
      error,
      importedCount,
      duplicateCount,
      warnings,
      rowCount: importedCount + duplicateCount + unmatchedStripeCount,
      failedCount: error ? 1 : 0,
    },
    select: {
      walletId: true,
      importedCount: true,
      duplicateCount: true,
      failedCount: true,
      error: true,
    },
  });
}

export async function importNihoAppAccountingPage(params: {
  db: PrismaClient;
  spotId: string;
  expectedCheckpoint: string | null;
  expectedGeneration: number;
  expectedContinuation: string | null;
  page: NihoAppAccountingPage;
  actor: string;
  batchIds: ReadonlyMap<string, string>;
  documentIds: ReadonlyMap<string, string>;
}) {
  return params.db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(${NIHO_APP_LOCK}::int4, hashtext(${params.spotId}))`;
    const spot = await tx.nihoAppAccountingSpot.findUniqueOrThrow({
      where: { spotId: params.spotId },
      include: { wallets: { where: { wallet: { isActive: true } } } },
    });
    if (
      spot.syncGeneration !== params.expectedGeneration ||
      spot.checkpoint !== params.expectedCheckpoint ||
      spot.continuation !== params.expectedContinuation
    )
      throw new Error("別の同期が先に完了しました");
    const wallets = new Map(
      spot.wallets.map(({ paymentMethod, walletId }) => [paymentMethod, walletId]),
    );
    const counts = emptyNihoAppAccountingCounts();
    const byWallet = new Map<string, PageCounts>();
    const bump = (walletId: string | null, field: keyof PageCounts) => {
      counts[field]++;
      if (!walletId) return;
      const own = byWallet.get(walletId) ?? emptyNihoAppAccountingCounts();
      own[field]++;
      byWallet.set(walletId, own);
    };

    for (const item of params.page.items) {
      const ids = sourceKey(spot.spotId, item);
      const where = { spotId_sourceKind_sourceId: ids };
      const previous = await tx.nihoAppAccountingRecord.findUnique({
        where,
        include: { walletTransaction: { select: { walletId: true } } },
      });
      const method = item.status === "UPSERT" ? paymentMethod(item) : null;
      const mappedWalletId = method ? wallets.get(method) : null;
      const walletId = mappedWalletId ?? previous?.walletTransaction?.walletId ?? null;
      if (previous && previous.revision >= item.number) {
        bump(walletId, "duplicateCount");
        continue;
      }
      const stripe = item.status === "UPSERT" && Boolean(item.kind && item.stripe);
      const previousId = previous?.walletTransactionId ?? null;
      if (previousId)
        await tx.$queryRaw`SELECT id FROM "wallet_transaction" WHERE id = ${previousId} FOR UPDATE`;
      const existing = previousId
        ? await tx.walletTransaction.findUnique({ where: { id: previousId } })
        : null;
      const isAppStatement = existing?.externalId.startsWith(IMPORTED_ID_PREFIX) ?? false;
      let transactionId = previousId;
      let needsCorrection = previous?.needsCorrection ?? false;

      if (stripe) {
        const stripeWalletId = wallets.get("STRIPE");
        const matched =
          stripeWalletId && item.status === "UPSERT"
            ? await stripeTransaction(tx, stripeWalletId, item)
            : null;
        transactionId = matched?.id ?? null;
        if (!transactionId)
          bump(walletId ?? spot.wallets[0]?.walletId ?? null, "unmatchedStripeCount");
      } else if (
        existing &&
        isAppStatement &&
        (existing.journalEntryId ||
          existing.status === "registered" ||
          existing.status === "transfer" ||
          (existing.status === "ignored" && existing.ignoredReason !== SOURCE_CANCELLATION))
      ) {
        // Registered rows remain linked to their original journal; the new revision is reviewed separately.
        needsCorrection = true;
        bump(walletId, "correctionCount");
      } else if (item.status === "UPSERT") {
        if (!mappedWalletId)
          throw new Error("NIHO アプリの決済手段に対応する口座を設定してください");
        const batchId = params.batchIds.get(mappedWalletId);
        if (!batchId) throw new Error("この口座の取込履歴を開始してください");
        const data = cashLine(item, ids, mappedWalletId, batchId);
        const line =
          existing && isAppStatement
            ? await tx.walletTransaction.update({
                where: { id: existing.id },
                data: {
                  ...data,
                  status: "pending",
                  suggestion: Prisma.DbNull,
                  ignoredReason: null,
                  settledAt: null,
                },
              })
            : await tx.walletTransaction.create({ data: { ...data, id: newId() } });
        transactionId = line.id;
      } else if (existing && isAppStatement) {
        await tx.walletTransaction.update({
          where: { id: existing.id },
          data: { status: "ignored", ignoredReason: SOURCE_CANCELLATION },
        });
      }

      await tx.nihoAppAccountingRecord.upsert({
        where,
        create: {
          ...ids,
          revision: item.number,
          walletTransactionId: transactionId,
          current: toAuditJson(item),
          needsCorrection,
        },
        update: {
          revision: item.number,
          walletTransactionId: transactionId,
          current: toAuditJson(item),
          needsCorrection,
        },
      });
      if (previousId && existing && !isAppStatement) await stripeHints(tx, previousId);
      if (stripe && transactionId && transactionId !== previousId)
        await stripeHints(tx, transactionId);
      if (transactionId && item.status === "UPSERT" && !item.kind) {
        for (const evidence of [...item.evidence].sort((left, right) =>
          left.id.localeCompare(right.id),
        )) {
          const documentId = params.documentIds.get(evidence.id);
          if (!documentId) throw new Error("証憑を確認できませんでした");
          await linkDocument(
            tx,
            { documentId, kind: "wallet_transaction", id: transactionId },
            { actor: params.actor },
          );
        }
      }
      if (transactionId) {
        await appendAuditLog(tx, {
          actor: params.actor,
          action: needsCorrection
            ? "wallet_transaction.source_correction"
            : "wallet_transaction.niho_app_sync",
          entity: "wallet_transaction",
          entityId: transactionId,
          after: { revision: item.number, status: item.status, needsCorrection },
        });
      }
      bump(walletId, "importedCount");
    }
    const stripeWalletId = wallets.get("STRIPE");
    if (params.page.checkpoint && stripeWalletId) {
      const linkedCount = await reconcileStripeHints(tx, spot.spotId, stripeWalletId);
      for (let index = 0; index < linkedCount; index++) bump(stripeWalletId, "importedCount");
    }
    await tx.nihoAppAccountingSpot.update({
      where: { spotId: spot.spotId },
      data: {
        checkpoint: params.page.checkpoint ?? spot.checkpoint,
        continuation: params.page.nextCursor,
      },
    });
    return { ...counts, byWallet };
  });
}

const METHODS_BY_WALLET_KIND: Readonly<Record<string, readonly string[]>> = {
  cash: ["CASH"],
  other: ["PAYPAY", "OTHER"],
  stripe: ["STRIPE"],
  bank: ["BANK_TRANSFER"],
  card: ["CARD"],
  owner: ["OTHER"],
};

export function nihoAppAccountingWalletMethods(kind: string) {
  return METHODS_BY_WALLET_KIND[kind] ?? [];
}

export async function listNihoAppAccountingRuleCategories(db: PrismaClient) {
  const rows = await db.walletTransaction.findMany({
    where: { nihoAppCategoryKey: { not: null }, nihoAppCategoryName: { not: null } },
    distinct: ["nihoAppCategoryKey"],
    select: { nihoAppCategoryKey: true, nihoAppCategoryName: true },
    orderBy: [{ nihoAppCategoryKey: "asc" }, { txnDate: "desc" }],
    take: 300,
  });
  return rows.flatMap(({ nihoAppCategoryKey, nihoAppCategoryName }) =>
    nihoAppCategoryKey && nihoAppCategoryName
      ? [{ key: nihoAppCategoryKey, name: nihoAppCategoryName }]
      : [],
  );
}

export async function getNihoAppAccountingWallet(db: PrismaClient, walletId: string) {
  return db.nihoAppAccountingWallet.findUnique({
    where: { walletId },
    select: { paymentMethod: true },
  });
}

export async function resetNihoAppAccountingPosition(
  db: PrismaClient,
  { walletId, actor }: { walletId: string; actor: string },
) {
  await db.$transaction(async (tx) => {
    const link = await tx.nihoAppAccountingWallet.findUnique({
      where: { walletId },
      select: { spotId: true },
    });
    if (!link) throw new SettingsError("対象口座はNIHO アプリと連携していません");
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(${NIHO_APP_LOCK}::int4, hashtext(${link.spotId}))`;
    const freshLink = await tx.nihoAppAccountingWallet.findUnique({
      where: { walletId },
      select: { spotId: true },
    });
    if (freshLink?.spotId !== link.spotId)
      throw new SettingsError("口座の連携設定を確認してください");
    await tx.nihoAppAccountingSpot.update({
      where: { spotId: link.spotId },
      data: { checkpoint: null, continuation: null, syncGeneration: { increment: 1 } },
    });
    await appendAuditLog(tx, {
      actor,
      action: "wallet.niho_app_sync_reset",
      entity: "wallet",
      entityId: walletId,
    });
  });
}

export async function applyNihoAppAccountingCorrection(
  db: PrismaClient,
  input: { id: string; expectedRevision: number; reason: string; actor: string },
) {
  if (!input.reason.trim())
    throw new SettingsError("訂正の理由を入力してください", { field: "reason" });
  return db.$transaction(async (tx) => {
    const pending = await tx.nihoAppAccountingRecord.findFirst({
      where: { walletTransactionId: input.id, needsCorrection: true },
    });
    if (!pending) throw new SettingsError("この訂正は処理済みです");
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(${NIHO_APP_LOCK}::int4, hashtext(${pending.spotId}))`;
    const scope = {
      spotId: pending.spotId,
      sourceKind: pending.sourceKind,
      sourceId: pending.sourceId,
    };
    const record = await tx.nihoAppAccountingRecord.findUnique({
      where: { spotId_sourceKind_sourceId: scope },
    });
    if (
      !record?.needsCorrection ||
      record.revision !== input.expectedRevision ||
      record.walletTransactionId !== input.id
    ) {
      throw new SettingsError("新しい訂正があります。明細を読み込み直してください");
    }
    const parsed = nihoAppAccountingPageSchema.safeParse({
      items: [record.current],
      nextCursor: null,
      checkpoint: "correction",
    });
    const item = parsed.success ? parsed.data.items[0] : undefined;
    const old = await tx.walletTransaction.findUniqueOrThrow({ where: { id: input.id } });
    if (
      !item ||
      !old.externalId.startsWith(IMPORTED_ID_PREFIX) ||
      (item.status === "UPSERT" && item.kind && item.stripe)
    ) {
      throw new SettingsError("元の連携記録を確認してください");
    }
    const destination =
      item.status === "UPSERT"
        ? await tx.nihoAppAccountingWallet.findFirst({
            where: {
              spotId: record.spotId,
              paymentMethod: item.paymentMethod ?? "",
              wallet: { isActive: true },
            },
            select: { walletId: true },
          })
        : null;
    if (item.status === "UPSERT" && !destination)
      throw new SettingsError("訂正後の決済手段に対応する口座を設定してください");
    const reopened =
      old.status === "pending"
        ? { reopenedIds: [input.id], reversal: null }
        : await reopenWalletTransaction(
            tx,
            input.id,
            { reason: input.reason },
            { actor: input.actor, applySourceCorrection: true },
          );
    if (item.status === "UPSERT" && destination) {
      const fields = cashLine(
        item,
        scope,
        destination.walletId,
        old.walletId === destination.walletId ? old.importBatchId : null,
      );
      const correctionDate = reopened.reversal
        ? new Date(reopened.reversal.entryDate + "T00:00:00Z")
        : null;
      await tx.walletTransaction.update({
        where: { id: input.id },
        data: {
          ...fields,
          txnDate:
            correctionDate && correctionDate > fields.txnDate ? correctionDate : fields.txnDate,
          nihoAppCategoryKey: null,
          nihoAppCategoryName: null,
          suggestion: Prisma.DbNull,
        },
      });
    } else {
      await tx.walletTransaction.update({
        where: { id: input.id },
        data: {
          status: "ignored",
          ignoredReason: SOURCE_CANCELLATION,
          nihoAppCategoryKey: null,
          nihoAppCategoryName: null,
        },
      });
    }
    await tx.nihoAppAccountingRecord.update({
      where: { spotId_sourceKind_sourceId: scope },
      data: { needsCorrection: false },
    });
    await appendAuditLog(tx, {
      actor: input.actor,
      action: "wallet_transaction.niho_app_correction_applied",
      entity: "wallet_transaction",
      entityId: input.id,
      reason: input.reason,
      after: {
        revision: record.revision,
        status: item.status,
        reversalId: reopened.reversal?.id ?? null,
      },
    });
    return reopened;
  });
}

export async function saveNihoAppAccountingWallet(
  db: PrismaClient,
  input: { walletId: string; spotId: string; paymentMethod: string; actor: string },
) {
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(input.spotId))
    throw new SettingsError("拠点の識別子を確認してください");
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(${NIHO_APP_LOCK}::int4, hashtext(${input.spotId}))`;
    const wallet = await tx.wallet.findUnique({
      where: { id: input.walletId },
      select: { kind: true, isActive: true, stripeAccount: { select: { id: true } } },
    });
    if (
      !wallet?.isActive ||
      !nihoAppAccountingWalletMethods(wallet.kind).includes(input.paymentMethod) ||
      (input.paymentMethod === "STRIPE" && !wallet.stripeAccount)
    ) {
      throw new SettingsError("対象口座と決済手段を確認してください");
    }
    const previous = await tx.nihoAppAccountingWallet.findUnique({
      where: { walletId: input.walletId },
    });
    if (previous?.spotId === input.spotId && previous.paymentMethod === input.paymentMethod) return;
    if (previous)
      throw new SettingsError("既存の連携は取込済みの記録を確認してから変更してください");
    await tx.nihoAppAccountingSpot.upsert({
      where: { spotId: input.spotId },
      create: { spotId: input.spotId },
      update: { checkpoint: null, continuation: null, syncGeneration: { increment: 1 } },
    });
    await tx.nihoAppAccountingWallet.create({
      data: { walletId: input.walletId, spotId: input.spotId, paymentMethod: input.paymentMethod },
    });
    await appendAuditLog(tx, {
      actor: input.actor,
      action: "wallet.niho_app_connect",
      entity: "wallet",
      entityId: input.walletId,
      after: { paymentMethod: input.paymentMethod },
    });
  });
}
