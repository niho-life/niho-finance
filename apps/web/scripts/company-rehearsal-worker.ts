import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import {
  createPrismaClient,
  createUser,
  getDocumentFile,
  getPrismaClient,
  JournalEntryNotFoundError,
  loadStoredEntry,
  postSimpleEntryWithDocument,
  registerDocument,
  resolveUserAccess,
} from "@niho-finance/db";
import { PDFDocument } from "pdf-lib";
import { getDocumentStorage } from "../lib/storage";
import { uploadSecret, verifyUploadToken } from "../lib/storage/local";
import { backupSinkFromEnv } from "../lib/backup/sink";

const url = new URL(process.env.DATABASE_URL ?? "");
const root = process.cwd();
const name = url.pathname.slice(1);
assert.match(basename(root), /^finance-rehearsal-[a-zA-Z0-9]+$/);
assert.equal(dirname(root), realpathSync("/tmp"));
assert.equal(url.searchParams.get("host"), root);
assert.equal(url.hostname, "localhost");
assert.match(name, /^niho_finance_[ab]$/);
assert.equal(process.env.NIHO_FINANCE_ENV, "local");
assert.equal(process.env.NIHO_FINANCE_STORAGE, "local");
assert.ok(process.env.NIHO_FINANCE_UPLOAD_SECRET);
const db = getPrismaClient();
const storage = getDocumentStorage();
const actor = "owner@example.com";
const email = (company: string) => `accountant-${company}@example.com`;
const key = "documents/2026/12/invoice.pdf";
const mime = "application/pdf";
const amount = (company: string) => (company === "a" ? "1100" : "2200");
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

async function seed(company: string) {
  const { seedDatabase } = await import("../../../packages/db/src/seed");
  assert.equal((await seedDatabase(db)).seeded, true);
  await createUser(db, { email: email(company), role: "accountant", name: "架空経理" }, { actor });
  const pdf = await PDFDocument.create();
  pdf.addPage();
  pdf.setTitle(`架空請求書 ${company}`);
  const bytes = await pdf.save();
  await storage.write(key, bytes, mime);
  const { document } = await registerDocument(
    db,
    {
      storageKey: key,
      originalName: `invoice-${company}.pdf`,
      kind: "invoice_in",
      source: "upload",
      mime,
      byteSize: bytes.length,
      sha256: hash(bytes),
    },
    { actor },
  );
  const wallet = await db.wallet.findFirstOrThrow({ where: { kind: "bank" } });
  const account = await db.account.findUniqueOrThrow({ where: { code: "5320" } });
  const segment = await db.segment.findUniqueOrThrow({ where: { code: "corporate" } });
  const entry = await postSimpleEntryWithDocument(
    db,
    {
      type: "expense",
      entryDate: "2026-12-07",
      description: `架空経費 ${company}`,
      counterpart: `wallet:${wallet.id}`,
      accountId: account.id,
      amount: amount(company),
      taxCategoryCode: "purchase_10",
      segmentId: segment.id,
      partnerId: "",
    },
    document.id,
    { actor },
  );
  const upload = await storage.createUploadTarget({ key, mime, byteSize: bytes.length });
  return {
    documentId: document.id,
    entryId: entry.id,
    upload: upload.url,
    database: name,
    sha256: hash(bytes),
  };
}

type Fixture = Awaited<ReturnType<typeof seed>>;
async function check({ company, own, other }: { company: string; own: Fixture; other: Fixture }) {
  assert.equal((await resolveUserAccess(db, actor)).state, "registered");
  assert.equal((await resolveUserAccess(db, email(company))).state, "registered");
  assert.equal(
    (await resolveUserAccess(db, email(company === "a" ? "b" : "a"))).state,
    "unregistered",
  );
  const entry = await loadStoredEntry(db, own.entryId);
  assert.equal(entry.description, `架空経費 ${company}`);
  await assert.rejects(loadStoredEntry(db, other.entryId), JournalEntryNotFoundError);
  const file = await getDocumentFile(db, own.documentId);
  assert.ok(file);
  assert.equal(file.storageKey, key);
  assert.equal(hash(await storage.read(key)), own.sha256);
  assert.notEqual(own.sha256, other.sha256);
  assert.equal(await getDocumentFile(db, other.documentId), null);
  const verify = (url: string) =>
    verifyUploadToken(new URL(url, "http://localhost").searchParams, uploadSecret());
  assert.equal(verify(own.upload).ok, true);
  assert.deepEqual(verify(other.upload), { ok: false, reason: "invalid" });
  const foreign = new URL(url);
  foreign.pathname = "/" + other.database;
  const client = createPrismaClient({ databaseUrl: foreign.href });
  try {
    await assert.rejects(
      client.$queryRaw`SELECT 1`,
      /permission denied|access denied|denied access/i,
    );
  } finally {
    await client.$disconnect();
  }
}

async function main() {
  const action = process.argv[2];
  const input = JSON.parse(process.env.REHEARSAL_INPUT ?? "") as
    "a" | "b" | Parameters<typeof check>[0];
  const company = typeof input === "string" ? input : input.company;
  assert.ok(company === "a" || company === "b");
  assert.equal(name, "niho_finance_" + company);
  assert.equal(process.env.NIHO_FINANCE_STORAGE_DIR, join(root, company, "evidence"));
  assert.equal(backupSinkFromEnv().describe(), join(root, company, "backup"));
  const [connection] = await db.$queryRaw<
    { db: string; role: string }[]
  >`SELECT current_database() AS db, current_user AS role`;
  assert.deepEqual(connection, { db: name, role: "book_" + company });
  if (action === "seed") return seed(company);
  assert.ok(typeof input !== "string");
  assert.equal(action, "check");
  await check(input);
  return true;
}
void main()
  .then((result) => console.log(JSON.stringify(result)))
  .finally(() => db.$disconnect());
