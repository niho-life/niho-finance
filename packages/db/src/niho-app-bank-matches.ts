import { addDays, daysBetween, type CalendarDate } from "@niho-finance/ledger";
import type {
  NihoAppRecord,
  NihoAppSalesGroup,
  Prisma,
  WalletKind,
  WalletTransaction,
} from "./prisma";
import { appendAuditLog, type Db } from "./audit";
import { fromDbDate, toDbDate } from "./dates";
import { linkDocument, unlinkDocument } from "./documents";
import { SettingsError } from "./errors";
import type { ActorOptions } from "./journal";
import { isNihoAppMatchMovement, nihoAppDescription, nihoAppRevisionSchema } from "./niho-app-feed";
import { nihoAppSalesPeriod } from "./niho-app-sales";
import { ensureNihoAppSalesGroup, projectNihoAppSalesStatement } from "./niho-app-sales-statements";
import { applyNihoAppMovement, isWalletMovement, nihoAppExternalId } from "./niho-app-sync";
import { lockSettings, runInTransaction } from "./transaction";

const MATCH_DAYS = 7;
const CHANGED = "候補が変わりました。明細を読み込み直して確認してください";

type MatchRow = Pick<WalletTransaction, "id" | "txnDate" | "amount" | "status"> & {
  wallet: { kind: WalletKind; isActive: boolean };
};

export interface NihoAppBankCandidate {
  key: string;
  date: CalendarDate;
  description: string;
  category: string | null;
  evidenceCount: number;
}

export function canMatchNihoApp(row: MatchRow): boolean {
  return (
    row.status === "pending" &&
    row.wallet.isActive &&
    row.amount !== 0n &&
    (row.wallet.kind === "bank" || row.wallet.kind === "card")
  );
}

async function findRecords(db: Db, rows: readonly MatchRow[]) {
  const ranges: Prisma.NihoAppRecordWhereInput[] = rows.filter(canMatchNihoApp).map((row) => {
    const date = fromDbDate(row.txnDate);
    return {
      matchAmount: row.amount,
      matchDate: {
        gte: toDbDate(addDays(date, -MATCH_DAYS)),
        lte: toDbDate(addDays(date, MATCH_DAYS)),
      },
      OR: [{ matchedTransactionId: null }, { matchedTransactionId: row.id }],
    };
  });
  if (ranges.length === 0) return [];
  return db.nihoAppRecord.findMany({
    where: {
      AND: [
        { OR: ranges },
        {
          OR: [
            { walletTransactionId: null },
            {
              walletTransaction: {
                is: { cancelledAt: null, status: "ignored", journalEntryId: null },
              },
            },
          ],
        },
      ],
    },
    orderBy: [{ matchDate: "desc" }, { spotId: "asc" }, { recordId: "asc" }],
  });
}

function matchFor(row: MatchRow, record: NihoAppRecord): NihoAppBankCandidate | null {
  if (
    !canMatchNihoApp(row) ||
    !record.matchDate ||
    record.matchAmount !== row.amount ||
    (record.matchedTransactionId && record.matchedTransactionId !== row.id)
  )
    return null;
  const date = fromDbDate(record.matchDate);
  if (Math.abs(daysBetween(date, fromDbDate(row.txnDate))) > MATCH_DAYS) return null;
  const revision = nihoAppRevisionSchema.safeParse(record.revision).data;
  if (
    !revision ||
    !isNihoAppMatchMovement(revision) ||
    (revision.method === "bank_transfer" && row.wallet.kind !== "bank")
  )
    return null;
  return {
    key: nihoAppExternalId(record.spotId, revision),
    date,
    description: nihoAppDescription(revision),
    category: revision.categoryName,
    evidenceCount: record.matchDocumentIds.length,
  };
}

export async function loadNihoAppBankCandidates(db: Db, rows: readonly MatchRow[]) {
  const records = await findRecords(db, rows);
  return new Map(
    rows
      .filter(canMatchNihoApp)
      .map((row) => [row.id, records.flatMap((record) => matchFor(row, record) ?? [])]),
  );
}

export async function setNihoAppBankMatch(
  db: Db,
  id: string,
  key: string | null,
  options: ActorOptions,
) {
  await runInTransaction(db, async (tx) => {
    await lockSettings(tx, "nihoApp");
    const current = await tx.nihoAppRecord.findUnique({ where: { matchedTransactionId: id } });
    const ids = [
      ...new Set([id, current?.walletTransactionId].filter((value): value is string => !!value)),
    ].sort();
    for (const rowId of ids)
      await tx.$queryRaw`SELECT id FROM wallet_transaction WHERE id = ${rowId} FOR UPDATE`;
    const row = await tx.walletTransaction.findUnique({
      where: { cancelledAt: null, id },
      include: { wallet: true },
    });
    if (!row || !canMatchNihoApp(row)) throw new SettingsError(CHANGED);
    const next =
      key === null
        ? null
        : (await findRecords(tx, [row])).find((record) => matchFor(row, record)?.key === key);
    if (key !== null && !next) throw new SettingsError(CHANGED);
    if (
      current?.recordId === next?.recordId &&
      current?.spotId === next?.spotId &&
      current?.matchedVersion === next?.version
    )
      return;

    const oldLinks = current?.matchedDocumentLinkIds.length
      ? await tx.documentLink.findMany({
          where: {
            id: { in: current.matchedDocumentLinkIds },
            walletTransactionId: id,
            document: { status: { not: "voided" } },
          },
          select: { documentId: true },
        })
      : [];
    const desired = new Set(next?.matchDocumentIds ?? []);
    const owned = new Set(oldLinks.map((link) => link.documentId));
    for (const documentId of [...new Set([...desired, ...owned])].sort()) {
      const target = { kind: "wallet_transaction" as const, id, documentId };
      if (desired.has(documentId) && !owned.has(documentId)) {
        const existing = await tx.documentLink.findFirst({
          where: { walletTransactionId: id, documentId },
        });
        if (!existing) {
          await linkDocument(tx, target, options);
          owned.add(documentId);
        }
      } else if (!desired.has(documentId)) {
        await unlinkDocument(tx, target, options);
        owned.delete(documentId);
      }
    }

    if (current) {
      const where = { spotId_recordId: { spotId: current.spotId, recordId: current.recordId } };
      const revision = nihoAppRevisionSchema.parse(current.revision);
      let walletTransactionId = current.walletTransactionId;
      const period =
        revision.kind === "movement" ? nihoAppSalesPeriod(current.spotId, revision) : null;
      const movement = isWalletMovement(revision) ? revision : null;
      const method = period?.method ?? movement?.method;
      let salesGroup: NihoAppSalesGroup | null = null;
      if (method) {
        const link = await tx.nihoAppWalletLink.findUnique({
          where: { spotId_method: { spotId: current.spotId, method } },
          include: { wallet: { select: { isActive: true } } },
        });
        if (!link?.wallet.isActive)
          throw new SettingsError("NIHO アプリの取込口座を接続してください");
        const previous = walletTransactionId
          ? await tx.walletTransaction.findUnique({
              where: { cancelledAt: null, id: walletTransactionId },
            })
          : null;
        if (period) salesGroup = await ensureNihoAppSalesGroup(tx, period, link.walletId);
        else if (movement)
          walletTransactionId = await applyNihoAppMovement(
            tx,
            current.spotId,
            movement,
            previous,
            link.walletId,
            previous?.importBatchId ?? null,
            current.matchDocumentIds,
            options.actor,
          );
      }
      await tx.nihoAppRecord.update({
        where,
        data: {
          matchedTransactionId: null,
          matchedVersion: null,
          matchedDocumentLinkIds: [],
          walletTransactionId,
          ...(salesGroup
            ? { salesGroupId: salesGroup.id, salesDocumentIds: current.matchDocumentIds }
            : {}),
        },
      });
      if (salesGroup?.ready)
        await projectNihoAppSalesStatement(tx, salesGroup, null, options.actor);
    }
    if (next) {
      const links = await tx.documentLink.findMany({
        where: { walletTransactionId: id, documentId: { in: [...owned] } },
        select: { id: true },
      });
      await tx.nihoAppRecord.update({
        where: { spotId_recordId: { spotId: next.spotId, recordId: next.recordId } },
        data: {
          matchedTransactionId: id,
          matchedVersion: next.version,
          matchedDocumentLinkIds: links.map((link) => link.id),
        },
      });
    }
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "wallet_transaction.niho_app_match",
      entity: "wallet_transaction",
      entityId: id,
      before: { version: current?.matchedVersion ?? null },
      after: { version: next?.version ?? null },
    });
  });
}
