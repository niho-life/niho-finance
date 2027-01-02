import type { Fixture } from "./company-rehearsal";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import {
  exportBackupSnapshot,
  getDocumentDetail,
  getPrismaClient,
  restoreBackupSnapshot,
  trialBalancesForBackup,
  type BackupSnapshot,
} from "@niho-finance/db";
import { backupBook } from "../lib/jobs/backup-book";
import { backupExportJob, backupFolder } from "../lib/jobs/backup-export";
import { getDocumentStorage } from "@niho-finance/storage";

const startedAt = new Date("2026-12-28T18:00:00Z");
const digest = (data: Uint8Array | string) => createHash("sha256").update(data).digest("hex");

type Pair = { own: Fixture; other: Fixture };

export async function evidence({ own, other }: Pair) {
  const db = getPrismaClient();
  const doc = await getDocumentDetail(db, own.documentId);
  assert.ok(doc);
  assert.ok(doc.links.some((link) => link.kind === "journal_entry" && link.id === own.entryId));
  assert.equal(doc.sha256, own.sha256);
  assert.equal(await getDocumentDetail(db, other.documentId), null);
  const content = await getDocumentStorage().read(doc.storageKey);
  assert.equal(digest(content), own.sha256);
}

export async function backup(pair: Pair, folder: string) {
  const prisma = getPrismaClient();
  const balances = await trialBalancesForBackup(prisma);
  assert.ok(balances.length > 0);
  await evidence(pair);
  const result = await backupExportJob({ prisma, startedAt, today: "2026-12-29" }, backupBook);
  const path = join(folder, backupFolder(startedAt));
  assert.equal(result.location, path);
  const snapshot = await readFile(join(path, "snapshot.json"), "utf8");
  const files = (await readdir(path, { recursive: true, withFileTypes: true })).filter((f) =>
    f.isFile(),
  );
  for (const file of files) {
    const bytes = await readFile(join(file.parentPath, file.name));
    for (const marker of [
      pair.other.documentId,
      pair.other.entryId,
      pair.other.sha256,
      pair.other.journalImportId,
      pair.other.journalImportItemId,
    ]) {
      assert.ok(!bytes.includes(marker), `Foreign data in ${file.name}`);
    }
  }
  for (const field of [
    "documentId",
    "entryId",
    "sha256",
    "journalImportId",
    "journalImportItemId",
  ] as const) {
    assert.ok(snapshot.includes(pair.own[field]));
  }
  const exported = await readFile(join(path, "trial-balance.json"), "utf8");
  assert.deepEqual(JSON.parse(exported), balances);
  return { path, balances: digest(JSON.stringify(balances)) };
}

export async function rejectRestore(source: string) {
  const snapshot = JSON.parse(
    await readFile(join(source, "snapshot.json"), "utf8"),
  ) as BackupSnapshot;
  await assert.rejects(
    restoreBackupSnapshot(getPrismaClient(), snapshot),
    /復元先のデータベースが空ではありません/,
  );
}

export async function compare(pair: Pair, folder: string) {
  const prisma = getPrismaClient();
  await evidence(pair);
  const snapshot = await exportBackupSnapshot(prisma, { now: startedAt });
  const files = (
    await readdir(join(folder, ".."), { recursive: true, withFileTypes: true })
  ).filter((f) => f.isFile());
  const hashes = await Promise.all(
    files.map(async (f) => [
      join(f.parentPath, f.name),
      digest(await readFile(join(f.parentPath, f.name))),
    ]),
  );
  return { snapshot: digest(JSON.stringify(snapshot)), hashes: hashes.sort() };
}
