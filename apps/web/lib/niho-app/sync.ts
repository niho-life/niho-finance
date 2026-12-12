import {
  findDocumentBySha256,
  NihoAppSyncError,
  runInTransaction,
  syncAllNihoAppWallets,
  syncNihoAppWallet,
  todayInJapan,
  type Db,
  type NihoAppEvidence,
  type NihoAppMovement,
} from "@niho-finance/db";
import { appEnv } from "../env";
import { saveBytesAsDocument, sha256Hex } from "../storage/save";
import { createNihoAppClient } from "./client";

export function nihoAppOptions(
  db: Db,
  actor: string,
  client?: ReturnType<typeof createNihoAppClient>,
) {
  const env = appEnv();
  const feed =
    client ??
    createNihoAppClient({
      feedUrl: env.NIHO_FINANCE_NIHO_APP_FEED_URL,
      evidenceUrl: env.NIHO_FINANCE_NIHO_APP_EVIDENCE_URL,
      audience: env.NIHO_FINANCE_NIHO_APP_AUDIENCE,
    });

  async function saveEvidence({
    spotId,
    movement,
    evidence,
  }: {
    spotId: string;
    movement: NihoAppMovement;
    evidence: NihoAppEvidence;
  }): Promise<string> {
    const existing = await findDocumentBySha256(db, evidence.sha256);
    if (existing) return existing.id;
    const bytes = await feed.readEvidence({
      spotId,
      recordId: movement.recordId,
      version: movement.version,
      evidenceId: evidence.id,
      byteSize: evidence.byteSize,
    });
    if (bytes.byteLength !== evidence.byteSize || sha256Hex(bytes) !== evidence.sha256) {
      throw new NihoAppSyncError("evidence");
    }
    const note = [
      evidence.receivedOn ? `受領日 ${evidence.receivedOn}` : null,
      evidence.receiptMethod
        ? `受領形態 ${evidence.receiptMethod === "paper" ? "紙" : "電子"}`
        : null,
    ]
      .filter(Boolean)
      .join("・");
    try {
      return await runInTransaction(db, async (tx) => {
        // Use the registration lock before uploading, so two syncs do not write two objects.
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${evidence.sha256}))::text`;
        const saved = await saveBytesAsDocument(
          tx,
          {
            bytes,
            mime: evidence.mime,
            kind: evidence.kind,
            source: "niho_app",
            txnDate: todayInJapan(new Date(movement.occurredAt)),
            amount: BigInt(movement.amountYen),
            partnerName: movement.counterparty,
            invoiceRegistrationNumber: movement.invoiceRegistrationNumber,
            note: note || null,
          },
          { actor },
        );
        return saved.documentId;
      });
    } catch {
      throw new NihoAppSyncError("evidence");
    }
  }

  return { feed, saveEvidence, actor };
}

export function runNihoAppSync(db: Db, actor: string, walletId: string) {
  return syncNihoAppWallet(db, walletId, nihoAppOptions(db, actor));
}

export function runAllNihoAppSync(db: Db, actor: string) {
  return syncAllNihoAppWallets(db, nihoAppOptions(db, actor));
}
