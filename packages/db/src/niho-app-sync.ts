import { createHash } from "node:crypto";
import { Prisma, type NihoAppWalletLink, type WalletTransaction } from "./prisma";
import { appendAuditLog, type Db } from "./audit";
import { fromDbDate, toDbDate, todayInJapan } from "./dates";
import { linkDocument } from "./documents";
import { SettingsError } from "./errors";
import { newId } from "./ids";
import { carriedPeriod, type ImportOutcome } from "./imports";
import type { ActorOptions } from "./journal";
import {
  isNihoAppMatchMovement,
  NIHO_APP_IMPORTER,
  nihoAppCursorSchema,
  nihoAppDescription,
  nihoAppIdSchema,
  nihoAppPageSchema,
  nihoAppSignedYen,
  nihoAppStripeIds,
  type NihoAppEvidence,
  type NihoAppFeed,
  type NihoAppMovement,
  type NihoAppRevision,
} from "./niho-app-feed";
import { lockSettings, runInTransaction, type Tx } from "./transaction";
import { nihoAppSalesPeriod, type NihoAppSalesMethod } from "./niho-app-sales";
import { ensureNihoAppSalesGroup, projectNihoAppSalesStatement } from "./niho-app-sales-statements";

const CONNECTION_CHANGED = "口座の接続が変わりました。もう一度同期してください";
const SYNC_FAILED = "同期を完了できませんでした。時間をおいてもう一度同期してください";
const INVALID_PAGE = "NIHO アプリから受け取った明細の形式を確認してください";
const MISSING_WALLET = "受取方法に対応する NIHO アプリの取込口座を設定してから同期してください";

export class NihoAppSyncError extends Error {
  constructor(readonly reason: "config" | "auth" | "network" | "response" | "evidence" | "cursor") {
    super("NIHO app sync failed");
  }
}

const errorMessages: Record<NihoAppSyncError["reason"], string> = {
  config: "NIHO アプリ連携の実行環境を設定してください",
  auth: "NIHO アプリに接続できません。連携の認証と対象拠点を確認してください",
  network: "NIHO アプリと通信できません。時間をおいてもう一度同期してください",
  response: INVALID_PAGE,
  cursor: "連携設定と開始日を確認し、口座の接続を設定し直してください",
  evidence: "証憑の原本を確認できません。NIHO アプリの証憑を確認してから同期してください",
};

export function nihoAppMethod(kind: string): "cash" | "paypay" | null {
  if (kind === "cash") return "cash";
  if (kind === "other") return "paypay";
  return null;
}

export async function saveNihoAppWalletLink(
  db: Db,
  {
    walletId,
    spotId,
    settlement,
  }: { walletId: string; spotId: string; settlement?: Exclude<NihoAppSalesMethod, "cash"> },
  { actor }: ActorOptions,
): Promise<void> {
  const input = nihoAppIdSchema.safeParse(spotId.trim());
  if (!input.success) throw new SettingsError("拠点 ID を確認してください", { field: "spotId" });

  await runInTransaction(db, async (tx) => {
    await lockSettings(tx, "nihoApp");
    const wallet = await tx.wallet.findUnique({ where: { id: walletId } });
    const method = wallet?.isActive
      ? wallet.kind === "other" && settlement
        ? settlement
        : nihoAppMethod(wallet.kind)
      : null;
    if (!method) throw new SettingsError("有効な現金または PayPay の口座を選んでください");
    const current = await tx.nihoAppWalletLink.findUnique({ where: { walletId } });
    if (current?.spotId === input.data && current.method === method) return;
    const clash = await tx.nihoAppWalletLink.findUnique({
      where: { spotId_method: { spotId: input.data, method } },
    });
    if (clash && clash.walletId !== walletId) {
      throw new SettingsError("この拠点の取込口座は接続済みです", { field: "spotId" });
    }
    const connection = { id: newId(), spotId: input.data, method };
    await tx.nihoAppWalletLink.upsert({
      where: { walletId },
      create: { walletId, ...connection },
      update: { ...connection, cursor: Prisma.DbNull, lastSyncedAt: null },
    });
    await appendAuditLog(tx, {
      actor,
      action: "wallet.connect_niho_app",
      entity: "wallet",
      entityId: walletId,
      after: { method },
    });
  });
}

export async function removeNihoAppWalletLink(
  db: Db,
  walletId: string,
  { actor }: ActorOptions,
): Promise<void> {
  await runInTransaction(db, async (tx) => {
    await lockSettings(tx, "nihoApp");
    const { count } = await tx.nihoAppWalletLink.deleteMany({ where: { walletId } });
    if (!count) return;
    await appendAuditLog(tx, {
      actor,
      action: "wallet.disconnect_niho_app",
      entity: "wallet",
      entityId: walletId,
    });
  });
}

interface SyncOptions extends ActorOptions {
  feed: NihoAppFeed;
  saveEvidence: (input: {
    spotId: string;
    movement: NihoAppMovement;
    evidence: NihoAppEvidence;
  }) => Promise<string>;
}

function eligibleLinks(spotId?: string) {
  return {
    ...(spotId ? { spotId } : {}),
    wallet: { isActive: true },
    OR: [
      { method: "cash", wallet: { kind: "cash" as const } },
      {
        method: { in: ["paypay", "spacemarket", "instabase"] },
        wallet: { kind: "other" as const },
      },
    ],
  } satisfies Prisma.NihoAppWalletLinkWhereInput;
}

function cursorOf(link: NihoAppWalletLink): string | null {
  return nihoAppCursorSchema.safeParse(link.cursor).data ?? null;
}

export function nihoAppExternalId(spotId: string, item: NihoAppRevision): string {
  const identity = createHash("sha256").update(`${spotId}:${item.recordId}`).digest("hex");
  return `niho_app:${identity}:${item.version}`;
}

export function isAppliedNihoAppRevision(external: string, version: number): boolean {
  return external.startsWith("niho_app:") && external.endsWith(`:${version}`);
}

export function isWalletMovement(item: NihoAppRevision): item is NihoAppMovement {
  return item.kind === "movement" && (item.method === "cash" || item.method === "paypay");
}

function emptyOutcome(walletId: string): ImportOutcome {
  return {
    batchId: null,
    walletId,
    source: "api",
    rowCount: 0,
    importedCount: 0,
    duplicateCount: 0,
    failedCount: 0,
    warnings: [],
    error: null,
  };
}

async function assertCurrentLinks(tx: Tx, spotId: string, snapshot: NihoAppWalletLink[]) {
  await lockSettings(tx, "nihoApp");
  const current = await tx.nihoAppWalletLink.findMany({ where: eligibleLinks(spotId) });
  const ids = new Set(snapshot.map((link) => link.id));
  if (current.length !== ids.size || current.some((link) => !ids.has(link.id))) {
    throw new SettingsError(CONNECTION_CHANGED);
  }
  return current;
}

async function lockMovement(tx: Tx, id: string | null): Promise<WalletTransaction | null> {
  if (!id) return null;
  await tx.$queryRaw`SELECT id FROM wallet_transaction WHERE id = ${id} FOR UPDATE`;
  return tx.walletTransaction.findUniqueOrThrow({ where: { id } });
}

export function nihoAppMovementData(item: NihoAppMovement) {
  const occurredAt = new Date(item.occurredAt);
  return {
    occurredAt,
    txnDate: toDbDate(todayInJapan(occurredAt)),
    amount: nihoAppSignedYen(item),
    descriptionRaw: nihoAppDescription(item),
    counterpartyRaw: item.counterparty,
    category: item.categoryKey,
  };
}

export async function applyNihoAppMovement(
  tx: Tx,
  spotId: string,
  item: NihoAppRevision,
  previous: WalletTransaction | null,
  walletId: string,
  batchId: string | null,
  documentIds: readonly string[],
  actor: string,
): Promise<string | null> {
  let id = previous?.id ?? null;
  // A journal entry belongs to the applied version. Preserve both until the owner corrects it.
  if (!previous || previous.journalEntryId === null) {
    const version = { externalId: nihoAppExternalId(spotId, item), importBatchId: batchId };
    if (isWalletMovement(item)) {
      const data = { ...nihoAppMovementData(item), ...version, walletId };
      if (previous) {
        await tx.walletTransaction.update({
          where: { id: previous.id },
          data: {
            ...data,
            status: "pending",
            settledAt: null,
            ignoredReason: null,
            ruleId: null,
            suggestion: Prisma.DbNull,
            autoPosted: false,
          },
        });
      } else {
        id = newId();
        await tx.walletTransaction.create({ data: { ...data, id, status: "pending" } });
      }
    } else if (previous) {
      await tx.walletTransaction.update({
        where: { id: previous.id },
        data: {
          ...version,
          status: "ignored",
          ignoredReason: "NIHO アプリで取込対象外になりました",
          settledAt: new Date(),
          ruleId: null,
          suggestion: Prisma.DbNull,
          autoPosted: false,
        },
      });
    }
  }
  if (id) {
    for (const documentId of new Set(documentIds)) {
      await linkDocument(tx, { kind: "wallet_transaction", id, documentId }, { actor });
    }
  }
  return id;
}

async function syncChange(
  db: Db,
  snapshot: NihoAppWalletLink[],
  spotId: string,
  item: NihoAppRevision,
  byWallet: Map<string, ImportOutcome>,
  options: SyncOptions,
): Promise<void> {
  const [first] = snapshot;
  if (!first) throw new SettingsError(CONNECTION_CHANGED);
  const movement = isWalletMovement(item) ? item : null;
  const salePeriod = item.kind === "movement" ? nihoAppSalesPeriod(spotId, item) : null;
  const destination = snapshot.find(
    (link) => link.method === (salePeriod?.method ?? movement?.method),
  );

  const match = isNihoAppMatchMovement(item) ? item : null;
  const where = { spotId_recordId: { spotId, recordId: item.recordId } };
  const documentIds: string[] = [];
  const evidenceOwner = match ?? (destination && item.kind === "movement" ? item : null);
  if (evidenceOwner?.evidence.length) {
    const previous = await db.nihoAppRecord.findUnique({
      where,
      select: {
        version: true,
        salesGroupId: true,
        matchDate: true,
        walletTransaction: { select: { status: true } },
      },
    });
    if (
      !previous ||
      previous.version < item.version ||
      (match && previous.version === item.version && !previous.matchDate) ||
      (salePeriod &&
        previous.version === item.version &&
        !previous.salesGroupId &&
        previous.walletTransaction?.status === "pending")
    ) {
      for (const evidence of evidenceOwner.evidence) {
        documentIds.push(await options.saveEvidence({ spotId, movement: evidenceOwner, evidence }));
      }
    }
  }

  const update = await runInTransaction(db, async (tx) => {
    await assertCurrentLinks(tx, spotId, snapshot);
    const stored = await tx.nihoAppRecord.findUnique({ where });
    const rowIds = [stored?.walletTransactionId, stored?.matchedTransactionId]
      .filter((id): id is string => !!id)
      .sort();
    const locked = new Map<string, WalletTransaction | null>();
    for (const id of rowIds) locked.set(id, await lockMovement(tx, id));
    const previous =
      (stored?.walletTransactionId && locked.get(stored.walletTransactionId)) || null;
    const groupPeriod =
      salePeriod &&
      !stored?.matchedTransactionId &&
      !previous?.journalEntryId &&
      (previous?.status !== "ignored" || !!stored?.salesGroupId)
        ? salePeriod
        : null;
    const walletId = destination ? destination.walletId : (previous?.walletId ?? first.walletId);
    const outcome = byWallet.get(walletId) ?? emptyOutcome(walletId);
    const changed =
      !stored ||
      stored.version < item.version ||
      (!!match && stored.version === item.version && stored.matchDate === null) ||
      (!!groupPeriod &&
        stored.version === item.version &&
        !stored.salesGroupId &&
        previous?.status === "pending");
    if (changed && (movement || groupPeriod) && !stored?.matchedTransactionId && !destination)
      throw new SettingsError(MISSING_WALLET);
    // Versions of a movement handled by another import path still carry a tombstone. Otherwise
    // replay could resurrect an earlier NIHO statement or an obsolete Stripe classification.
    const visibleChange =
      changed &&
      (movement !== null ||
        groupPeriod !== null ||
        match !== null ||
        item.kind === "stripe" ||
        stored !== null);
    if (changed && movement) {
      const date = fromDbDate(nihoAppMovementData(movement).txnDate);
      const period = await carriedPeriod(tx, [date], true);
      if (period?.includes(date)) {
        const carriedCount = (outcome.carriedCount ?? 0) + 1;
        const carriedMessage = period.message(carriedCount);
        return {
          ...outcome,
          carriedCount,
          carriedMessage,
          warnings: [carriedMessage],
          rowCount: outcome.rowCount + 1,
        };
      }
    }
    const next = {
      ...outcome,
      rowCount: outcome.rowCount + Number(visibleChange || !changed),
      importedCount: outcome.importedCount + Number(visibleChange),
      duplicateCount: outcome.duplicateCount + Number(!changed),
    };

    let transactionId = previous?.id ?? null;
    const salesGroup =
      changed && groupPeriod && destination
        ? await ensureNihoAppSalesGroup(tx, groupPeriod, destination.walletId)
        : null;
    if (visibleChange) {
      const dated = movement ?? match;
      const date = dated ? nihoAppMovementData(dated).txnDate : previous?.txnDate;
      if (!next.batchId) {
        next.batchId = newId();
        await tx.importBatch.create({
          data: {
            id: next.batchId,
            walletId,
            source: "api",
            importer: NIHO_APP_IMPORTER,
            executedBy: options.actor,
            rowCount: next.rowCount,
            importedCount: next.importedCount,
            duplicateCount: next.duplicateCount,
            periodFrom: date,
            periodTo: date,
          },
        });
      } else {
        const batch = await tx.importBatch.findUniqueOrThrow({ where: { id: next.batchId } });
        await tx.importBatch.update({
          where: { id: next.batchId },
          data: {
            rowCount: next.rowCount,
            importedCount: next.importedCount,
            duplicateCount: next.duplicateCount,
            ...(date && (!batch.periodFrom || date < batch.periodFrom) ? { periodFrom: date } : {}),
            ...(date && (!batch.periodTo || date > batch.periodTo) ? { periodTo: date } : {}),
          },
        });
      }
      // Review a matched bank/card statement before moving its source to direct posting.
      if (!stored?.matchedTransactionId || (!movement && !salePeriod))
        transactionId = await applyNihoAppMovement(
          tx,
          spotId,
          salesGroup ? { kind: "cancelled", recordId: item.recordId, version: item.version } : item,
          previous,
          walletId,
          next.batchId,
          salesGroup ? [] : documentIds,
          options.actor,
        );
      await appendAuditLog(tx, {
        actor: options.actor,
        action: "import_batch.niho_app_revision",
        entity: "import_batch",
        entityId: next.batchId,
        before: { version: stored?.version ?? null },
        after: {
          version: item.version,
          walletTransactionId: transactionId,
          adjustmentRequired: !!previous?.journalEntryId,
        },
      });
    }
    if (changed) {
      const data = {
        version: item.version,
        revision: item,
        stripeIds: item.kind === "stripe" ? nihoAppStripeIds(item) : [],
        matchAmount: match ? nihoAppSignedYen(match) : null,
        matchDate: match ? nihoAppMovementData(match).txnDate : null,
        matchDocumentIds: [...new Set(documentIds)],
        salesGroupId: salesGroup?.id ?? null,
        salesDocumentIds: salesGroup ? [...new Set(documentIds)] : [],
      };
      await tx.nihoAppRecord.upsert({
        where,
        create: { spotId, recordId: item.recordId, ...data, walletTransactionId: transactionId },
        update: { ...data, walletTransactionId: transactionId },
      });
      const groupIds = [stored?.salesGroupId, salesGroup?.id].filter((id): id is string => !!id);
      if (groupIds.length)
        await tx.nihoAppSalesGroup.updateMany({
          where: { id: { in: groupIds } },
          data: { ready: false },
        });
      if (!visibleChange) {
        await appendAuditLog(tx, {
          actor: options.actor,
          action: "wallet.niho_app_checkpoint",
          entity: "wallet",
          entityId: walletId,
          after: { version: item.version },
        });
      }
    }
    return next;
  });
  byWallet.set(update.walletId, update);
}

async function finish(
  db: Db,
  spotId: string,
  links: NihoAppWalletLink[],
  byWallet: Map<string, ImportOutcome>,
  actor: string,
  error: string | null,
  startedAt: Date,
): Promise<ImportOutcome[]> {
  return runInTransaction(db, async (tx) => {
    if (!error) {
      await assertCurrentLinks(tx, spotId, links);
      await tx.nihoAppWalletLink.updateMany({
        where: {
          id: { in: links.map((link) => link.id) },
          OR: [{ lastSyncedAt: null }, { lastSyncedAt: { lt: startedAt } }],
        },
        data: { lastSyncedAt: startedAt },
      });
    }
    for (const { walletId } of links) {
      if (!byWallet.has(walletId)) byWallet.set(walletId, emptyOutcome(walletId));
    }
    const outcomes: ImportOutcome[] = [];
    for (const before of byWallet.values()) {
      const outcome = {
        ...before,
        batchId: before.batchId ?? (error || before.carriedCount ? newId() : null),
        rowCount: before.rowCount + Number(error !== null),
        failedCount: Number(error !== null),
        error,
      };
      if (outcome.batchId) {
        const data = {
          rowCount: outcome.rowCount,
          duplicateCount: outcome.duplicateCount,
          failedCount: outcome.failedCount,
          warnings: outcome.warnings,
          error,
        };
        await tx.importBatch.upsert({
          where: { id: outcome.batchId },
          update: data,
          create: {
            ...data,
            id: outcome.batchId,
            walletId: outcome.walletId,
            source: "api",
            importer: NIHO_APP_IMPORTER,
            executedBy: actor,
            importedCount: outcome.importedCount,
          },
        });
      }
      await appendAuditLog(tx, {
        actor,
        action: "import_batch.sync",
        entity: outcome.batchId ? "import_batch" : "wallet",
        entityId: outcome.batchId ?? outcome.walletId,
        after: outcome,
      });
      outcomes.push(outcome);
    }
    return outcomes;
  });
}

async function savePageCursor(
  db: Db,
  spotId: string,
  links: NihoAppWalletLink[],
  cursor: string,
  completion?: { actor: string; batches: Map<string, ImportOutcome> },
): Promise<NihoAppWalletLink[]> {
  return runInTransaction(db, async (tx) => {
    const current = await assertCurrentLinks(tx, spotId, links);
    const expected = new Map(links.map((link) => [link.id, cursorOf(link)]));
    if (current.some((link) => cursorOf(link) !== expected.get(link.id))) {
      throw new SettingsError(CONNECTION_CHANGED);
    }
    if (completion) {
      const groups = await tx.nihoAppSalesGroup.findMany({ where: { spotId, ready: false } });
      for (const group of groups)
        await projectNihoAppSalesStatement(
          tx,
          group,
          completion.batches.get(group.walletId)?.batchId ?? null,
          completion.actor,
        );
    }
    await tx.nihoAppWalletLink.updateMany({
      where: { id: { in: links.map((link) => link.id) } },
      data: { cursor },
    });
    return links.map((link) => ({ ...link, cursor }));
  });
}

async function syncSpot(
  db: Db,
  spotId: string,
  links: NihoAppWalletLink[],
  options: SyncOptions,
): Promise<ImportOutcome[]> {
  const startedAt = new Date();
  const byWallet = new Map<string, ImportOutcome>();
  try {
    let snapshot = links;
    const saved = links[0] ? cursorOf(links[0]) : null;
    let cursor = links.every((link) => cursorOf(link) === saved) ? saved : null;
    const visited = new Set([cursor]);

    for (;;) {
      const page = nihoAppPageSchema.safeParse(await options.feed.readPage({ spotId, cursor }));
      if (!page.success) throw new NihoAppSyncError("response");
      const { nextCursor, checkpoint, records } = page.data;
      if (nextCursor && visited.has(nextCursor)) throw new NihoAppSyncError("response");
      for (const item of records) await syncChange(db, snapshot, spotId, item, byWallet, options);

      if (checkpoint !== null) {
        await savePageCursor(db, spotId, snapshot, checkpoint, {
          actor: options.actor,
          batches: byWallet,
        });
        break;
      }
      if (nextCursor === null) throw new NihoAppSyncError("response");
      snapshot = await savePageCursor(db, spotId, snapshot, nextCursor);
      visited.add(nextCursor);
      cursor = nextCursor;
    }
    return await finish(db, spotId, links, byWallet, options.actor, null, startedAt);
  } catch (error) {
    let message = SYNC_FAILED;
    if (error instanceof NihoAppSyncError) message = errorMessages[error.reason];
    if (
      error instanceof SettingsError &&
      [CONNECTION_CHANGED, MISSING_WALLET].includes(error.message)
    ) {
      message = error.message;
    }
    return finish(db, spotId, links, byWallet, options.actor, message, startedAt);
  }
}

export async function syncNihoAppWallet(
  db: Db,
  walletId: string,
  options: SyncOptions,
): Promise<ImportOutcome> {
  const link = await db.nihoAppWalletLink.findFirst({ where: { ...eligibleLinks(), walletId } });
  if (!link) throw new SettingsError("口座の設定で NIHO アプリに接続してください");
  const links = await db.nihoAppWalletLink.findMany({
    where: eligibleLinks(link.spotId),
    orderBy: { method: "asc" },
  });
  const outcomes = await syncSpot(db, link.spotId, links, options);
  const selected =
    outcomes.find((outcome) => outcome.walletId === walletId) ?? emptyOutcome(walletId);
  const carriedCount = outcomes.reduce((sum, o) => sum + (o.carriedCount ?? 0), 0);
  return {
    ...selected,
    ...(carriedCount
      ? { carriedCount, carriedMessage: outcomes.map((o) => o.carriedMessage ?? "").join("") }
      : {}),
    importedCount: outcomes.reduce((sum, outcome) => sum + outcome.importedCount, 0),
    duplicateCount: outcomes.reduce((sum, outcome) => sum + outcome.duplicateCount, 0),
  };
}

export async function syncAllNihoAppWallets(
  db: Db,
  options: SyncOptions,
): Promise<ImportOutcome[]> {
  const links = await db.nihoAppWalletLink.findMany({
    where: eligibleLinks(),
    orderBy: [{ spotId: "asc" }, { method: "asc" }],
  });
  const results: ImportOutcome[] = [];
  const groups = new Map<string, NihoAppWalletLink[]>();
  for (const link of links) {
    const group = groups.get(link.spotId) ?? [];
    if (group.length === 0) groups.set(link.spotId, group);
    group.push(link);
  }
  for (const [spotId, group] of groups) {
    results.push(...(await syncSpot(db, spotId, group, options)));
  }
  return results;
}
