import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type * as Db from "@niho-finance/db";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as Actor from "@/lib/actor";
import type { CompleteResponse, PrepareResponse } from "@/lib/documents/api-types";
import { keepImportFileAsDocument } from "@/lib/documents/import-evidence";
import type * as Storage from "@niho-finance/storage";
import { composeDocumentStorage } from "@niho-finance/storage/compose";
import { newDocumentKey } from "@niho-finance/storage/keys";
import {
  createLocalDocumentStorage,
  createLocalStagingStorage,
  type LocalDocumentStorage,
  type LocalStagingStorage,
} from "@niho-finance/storage/local";
import { saveBytesAsDocument, sha256Hex } from "@niho-finance/storage/save";

// prepare / complete with real local storages (13-documents §4.2); the database is a stub.
const db = vi.hoisted(() => ({
  findDocumentBySha256: vi.fn(),
  registerDocument: vi.fn(),
  replaceDocument: vi.fn(),
  attachEmailDocument: vi.fn(),
  attachImportBatchDocument: vi.fn(),
  getDocumentDetail: vi.fn(),
  keepStagedDocument: vi.fn(),
  lockStorageKey: vi.fn(),
  removeIfUnregistered: vi.fn(),
}));
const state = vi.hoisted((): { storages: unknown } => ({ storages: null }));

vi.mock("@niho-finance/db", async (importOriginal) => ({
  ...(await importOriginal<typeof Db>()),
  getPrismaClient: () => ({}),
  runInTransaction: (_db: unknown, run: (tx: unknown) => unknown) => run({}),
  ...db,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/authz", () => ({ authorizeRoute: () => Promise.resolve(null) }));
vi.mock("@/lib/actor", async (importOriginal) => ({
  ...(await importOriginal<typeof Actor>()),
  actor: () => Promise.resolve("tester@example.com"),
}));
vi.mock("@/lib/reader/automatic", () => ({ scheduleAutomaticReading: () => false }));
vi.mock("@niho-finance/storage", async (importOriginal) => ({
  ...(await importOriginal<typeof Storage>()),
  getEvidenceStorages: () => state.storages,
}));

const { POST: prepare } = await import("@/app/api/documents/prepare/route");
const { POST: complete } = await import("@/app/api/documents/complete/route");

const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
const file = {
  sha256: sha256Hex(jpeg),
  mime: "image/jpeg",
  byteSize: jpeg.byteLength,
  originalName: "photo.jpg",
  source: "camera",
};

let rootDir: string;
let kept: LocalDocumentStorage;
let staging: LocalStagingStorage;

beforeEach(async () => {
  rootDir = await mkdtemp(path.join(os.tmpdir(), "niho-finance-staging-routes-"));
  const options = { rootDir: path.join(rootDir, "documents"), secret: "test-upload-secret" };
  kept = createLocalDocumentStorage(options);
  staging = createLocalStagingStorage(options);
  state.storages = { kept, staging, documents: composeDocumentStorage(kept, staging) };
  const saved = (duplicate: boolean) => ({
    document: { id: "document-1", amount: null },
    duplicate,
  });
  db.findDocumentBySha256.mockResolvedValue(null);
  db.registerDocument.mockResolvedValue(saved(false));
  db.replaceDocument.mockResolvedValue(saved(false));
  db.removeIfUnregistered.mockImplementation(
    async (_db: unknown, _key: string, remove: () => Promise<void>) => remove(),
  );
});

afterEach(async () => {
  vi.resetAllMocks();
  await rm(rootDir, { recursive: true, force: true });
});

const post = (body: unknown) =>
  new Request("http://localhost:3000/api/documents", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

describe("prepare", () => {
  const isStaging = async (body: unknown) => {
    const response = (await (await prepare(post(body))).json()) as PrepareResponse;
    if (response.kind !== "upload") throw new Error("expected an upload target");
    return response.url.includes("staging=1");
  };

  it("sends a photo to the staging storage and everything else to the evidence storage", async () => {
    expect(await isStaging(file)).toBe(true);
    expect(await isStaging({ ...file, mime: "image/png", originalName: "screen.png" })).toBe(false);
    expect(await isStaging({ ...file, mailAttachmentOnly: true })).toBe(false);
    state.storages = { kept, staging: null, documents: kept };
    expect(await isStaging(file)).toBe(false);
  });
});

describe("complete", () => {
  async function uploaded(storage: LocalDocumentStorage) {
    const key = newDocumentKey(file.mime);
    await storage.write(key, jpeg, file.mime);
    return { ...file, key };
  }
  const options = () => db.registerDocument.mock.calls[0]?.[2] as unknown;

  it("registers a staged photo as staged", async () => {
    const body = await uploaded(staging);
    const response = await complete(post(body));
    expect(await response.json()).toMatchObject({
      documentId: "document-1",
    } satisfies Partial<CompleteResponse>);
    expect(options()).toEqual({ actor: "tester@example.com", staging: "staged" });
    expect(await staging.stat(body.key)).not.toBeNull();
  });

  it("registers one that is used from the start as keeping", async () => {
    await complete(post({ ...(await uploaded(staging)), emailOriginalId: "mail-1" }));
    expect(options()).toMatchObject({ staging: "keeping" });
    await complete(
      post({ ...(await uploaded(staging)), supersedesId: "document-0", reason: "撮り直し" }),
    );
    expect(db.replaceDocument.mock.calls[0]?.[2]).toMatchObject({ inStaging: true });
  });

  it("registers a file in the evidence storage as before", async () => {
    await complete(post(await uploaded(kept)));
    expect(options()).toEqual({ actor: "tester@example.com" });
  });

  it("deletes the photo again when the same one is stored already", async () => {
    db.registerDocument.mockResolvedValue({
      document: { id: "document-0", amount: null },
      duplicate: true,
    });
    const body = await uploaded(staging);
    expect(await (await complete(post(body))).json()).toMatchObject({ duplicate: true });
    expect(await staging.stat(body.key)).toBeNull();
  });

  it("deletes the photo again when it is refused, and answers the same if that fails", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const wrong = { ...(await uploaded(staging)), sha256: "0".repeat(64) };
    db.removeIfUnregistered.mockRejectedValueOnce(new Error("database is down"));
    const first = await complete(post(wrong));
    expect(await staging.stat(wrong.key)).not.toBeNull();
    const second = await complete(post(wrong));
    expect(await staging.stat(wrong.key)).toBeNull();
    expect([first.status, second.status]).toEqual([400, 400]);
    expect(await first.json()).toEqual(await second.json());
    expect(db.registerDocument).not.toHaveBeenCalled();
  });

  it("registers nothing when the photo is deleted while it is checked", async () => {
    const body = await uploaded(staging);
    db.lockStorageKey.mockImplementation(() => staging.remove(body.key));
    expect((await complete(post(body))).status).toBe(400);
    expect(db.registerDocument).not.toHaveBeenCalled();
  });
});

it("reuses the mailed statement by its SHA-256 when the owner imports it", async () => {
  const bytes = new TextEncoder().encode("日付,金額\n2026-01-01,100");
  const emailFile = { id: "mail-file", kind: "statement", source: "email" };
  db.findDocumentBySha256.mockResolvedValue(emailFile);
  db.getDocumentDetail.mockResolvedValue(emailFile);
  const options = { actor: "tester@example.com" };
  const id = await keepImportFileAsDocument(
    {} as Db.PrismaClient,
    { batchId: "batch", bytes, fileName: "明細.txt" },
    options,
  );
  expect(id).toBe(emailFile.id);
  expect(db.findDocumentBySha256).toHaveBeenCalledWith({}, sha256Hex(bytes));
  expect(db.registerDocument).not.toHaveBeenCalled();
  expect(db.attachImportBatchDocument).toHaveBeenCalledWith(
    {},
    { batchId: "batch", documentId: id },
    options,
  );
});

describe("the same photo from the server", () => {
  const save = () =>
    saveBytesAsDocument(
      {} as Db.PrismaClient,
      { bytes: jpeg, mime: file.mime, source: "upload" },
      { actor: "tester@example.com", storage: kept },
    );

  it("keeps the one that is staged, and stores a new one when that was just cancelled", async () => {
    db.findDocumentBySha256.mockResolvedValue({ id: "document-0" });
    db.getDocumentDetail.mockResolvedValueOnce({ id: "document-0" });
    expect(await save()).toMatchObject({ documentId: "document-0", duplicate: true });
    expect(db.keepStagedDocument).toHaveBeenCalledWith({}, "document-0");
    expect(db.registerDocument).not.toHaveBeenCalled();
    db.getDocumentDetail.mockResolvedValueOnce(null);
    expect(await save()).toMatchObject({ documentId: "document-1", duplicate: false });
  });
});
