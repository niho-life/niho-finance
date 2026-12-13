import {
  emptyNihoAppAccountingCounts,
  finishNihoAppAccountingBatch,
  importNihoAppAccountingPage,
  listNihoAppAccountingSpots,
  startNihoAppAccountingBatch,
  settleImportedWalletTransactions,
  type NihoAppAccountingEvidence,
  type PrismaClient,
} from "@niho-finance/db";
import { saveBytesAsDocument } from "@/lib/storage/save";
import {
  createNihoAppAccountingClient,
  NihoAppAccountingError,
} from "./niho-app-accounting-client";

const MAX_PAGES = 100;
const SYNC_FAILED = "NIHO アプリの会計記録を取り込めませんでした";

function readableFailure(error: unknown) {
  if (error instanceof NihoAppAccountingError) {
    if (error.status === 400) return "連携設定を確認してください。前回の同期位置を使えません";
    if (error.status === 401 || error.status === 403)
      return "NIHO アプリの会計連携の認証を確認してください";
    if (error.status === 404) return "NIHO アプリでこの拠点の会計連携が有効か確認してください";
    return error.message;
  }
  return SYNC_FAILED;
}

async function keepEvidence(
  db: PrismaClient,
  evidence: NihoAppAccountingEvidence,
  contents: Uint8Array,
  actor: string,
) {
  const kind =
    evidence.documentType === "RECEIPT"
      ? "receipt"
      : evidence.documentType === "INVOICE"
        ? "invoice_in"
        : "other";
  return saveBytesAsDocument(
    db,
    {
      bytes: contents,
      mime: evidence.contentType,
      kind,
      source: "upload",
      note: `NIHO アプリから同期 · 受領日 ${evidence.receivedOn} · ${evidence.receiptForm === "PAPER" ? "紙" : "電子"}`,
    },
    { actor },
  );
}

export async function syncNihoAppAccounting(options: {
  db: PrismaClient;
  actor: string;
  walletId?: string;
  client?: ReturnType<typeof createNihoAppAccountingClient>;
}) {
  const { db, actor } = options;
  const scopes = await listNihoAppAccountingSpots(db, options.walletId);
  const outcomes = [];
  for (const scope of scopes) {
    const batchIds = new Map<string, string>();
    const countsByWallet = new Map<string, ReturnType<typeof emptyNihoAppAccountingCounts>>();
    let error: string | null = null;
    try {
      for (const { walletId } of scope.wallets) {
        const batch = await startNihoAppAccountingBatch(db, walletId, actor);
        batchIds.set(walletId, batch.id);
      }
      const client = options.client ?? createNihoAppAccountingClient();
      const documentIds = new Map<string, string>();
      const visited = new Set<string>();
      let cursor = scope.continuation ?? scope.checkpoint;
      let expectedContinuation = scope.continuation;
      for (let pageNumber = 0; pageNumber < MAX_PAGES; pageNumber++) {
        if (cursor !== null) {
          if (visited.has(cursor))
            throw new NihoAppAccountingError("NIHO アプリの同期位置が進みません");
          visited.add(cursor);
        }
        const page = await client.page(scope.spotId, cursor);
        for (const change of page.items) {
          if (change.status !== "UPSERT" || change.kind) continue;
          for (const evidence of change.evidence) {
            if (documentIds.has(evidence.id)) continue;
            const contents = await client.evidence(scope.spotId, evidence);
            const document = await keepEvidence(db, evidence, contents, actor);
            documentIds.set(evidence.id, document.documentId);
          }
        }
        const result = await importNihoAppAccountingPage({
          db,
          spotId: scope.spotId,
          expectedCheckpoint: scope.checkpoint,
          expectedGeneration: scope.syncGeneration,
          expectedContinuation,
          page,
          actor,
          batchIds,
          documentIds,
        });
        for (const [walletId, values] of result.byWallet) {
          const counts = countsByWallet.get(walletId) ?? emptyNihoAppAccountingCounts();
          counts.importedCount += values.importedCount;
          counts.duplicateCount += values.duplicateCount;
          counts.correctionCount += values.correctionCount;
          counts.unmatchedStripeCount += values.unmatchedStripeCount;
          countsByWallet.set(walletId, counts);
        }
        expectedContinuation = page.nextCursor;
        cursor = page.nextCursor;
        if (cursor === null) break;
      }
      if (cursor !== null) {
        error = "同期の続きは次回の実行で読み込みます";
      } else {
        const pending = await db.walletTransaction.findMany({
          where: {
            walletId: { in: [...batchIds.keys()] },
            status: "pending",
            nihoAppCategoryKey: { not: null },
          },
          select: { id: true },
          orderBy: [{ txnDate: "asc" }, { id: "asc" }],
        });
        await settleImportedWalletTransactions(
          db,
          pending.map(({ id }) => id),
          { actor, nihoAppRulesOnly: true },
        );
      }
    } catch (cause) {
      error = readableFailure(cause);
    }
    for (const [walletId, batchId] of batchIds) {
      const summary = countsByWallet.get(walletId) ?? emptyNihoAppAccountingCounts();
      const outcome = await finishNihoAppAccountingBatch(db, batchId, summary, error);
      outcomes.push({ ...outcome, batchId });
    }
  }
  return outcomes;
}
