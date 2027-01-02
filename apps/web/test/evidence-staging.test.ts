import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type * as Db from "@niho-finance/db";
import type { StagedFile } from "@niho-finance/db";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as Storage from "@niho-finance/storage";
import type { EvidenceStorages, StagingStorage } from "@niho-finance/storage";
import { newDocumentKey } from "@niho-finance/storage/keys";
import {
  createLocalDocumentStorage,
  createLocalStagingStorage,
  LOCAL_UPLOAD_PATH,
  type LocalDocumentStorage,
  type LocalStagingStorage,
} from "@niho-finance/storage/local";
import { StoredFileExistsError, StoredFileNotFoundError } from "@niho-finance/storage/types";

// The rows of `document`, as far as the job sees them.
const state = vi.hoisted(
  (): {
    files: StagedFile[];
    storages: unknown;
    recordFails: boolean;
    registered: Set<string>;
  } => ({ files: [], storages: null, recordFails: false, registered: new Set() }),
);

vi.mock("@niho-finance/db", async (importOriginal) => ({
  ...(await importOriginal<typeof Db>()),
  getPrismaClient: () => ({}),
  findDocumentBySha256: vi.fn().mockResolvedValue(null),
  registerDocument: vi.fn().mockResolvedValue({ document: { id: "doc" }, duplicate: false }),
  listStagedFiles: (_db: unknown, staging: string, limit: number) =>
    Promise.resolve(state.files.filter((file) => file.staging === staging).slice(0, limit)),
  getStagedFile: (_db: unknown, id: string) =>
    Promise.resolve(state.files.find((file) => file.id === id) ?? null),
  recordKeptDocument: (_db: unknown, id: string) => {
    if (state.recordFails) return Promise.reject(new Error("database is down"));
    const file = state.files.find((item) => item.id === id);
    if (file) file.staging = null;
    return Promise.resolve();
  },
  recordDiscardedFile: (_db: unknown, id: string) => {
    if (state.recordFails) return Promise.reject(new Error("database is down"));
    const file = state.files.find((item) => item.id === id);
    if (file) file.staging = null;
    return Promise.resolve();
  },
  removeIfUnregistered: async (_db: unknown, key: string, remove: () => Promise<void>) => {
    if (state.registered.has(key)) return false;
    await remove();
    return true;
  },
}));
vi.mock("@niho-finance/storage", async (importOriginal) => ({
  ...(await importOriginal<typeof Storage>()),
  getEvidenceStorages: () => state.storages,
}));

const { composeDocumentStorage } = await import("@niho-finance/storage/compose");
const { prepareDocument, sha256Hex } = await import("@niho-finance/storage/save");
const { deleteDiscardedPhoto, removeUnusedPhoto, settleStagedPhotos } =
  await import("@/lib/documents/staging");
const { evidenceStagingJob } = await import("@/lib/jobs/evidence-staging");
const { isStagedUpload } = await import("@niho-finance/db");

const MIME = "image/jpeg";
const prisma = {} as Db.PrismaClient;
const bytesOf = (text: string) => new TextEncoder().encode(text);

let rootDir: string;
let kept: LocalDocumentStorage;
let staging: LocalStagingStorage;

beforeEach(async () => {
  rootDir = await mkdtemp(path.join(os.tmpdir(), "niho-finance-staging-"));
  const options = { rootDir: path.join(rootDir, "documents"), secret: "test-upload-secret" };
  kept = createLocalDocumentStorage(options);
  staging = createLocalStagingStorage(options);
  state.files = [];
  state.recordFails = false;
  state.registered.clear();
  state.storages = { kept, staging, documents: composeDocumentStorage(kept, staging) };
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(rootDir, { recursive: true, force: true });
});

async function staged(status: "keeping" | "discarding", content = `photo ${Math.random()}`) {
  const bytes = bytesOf(content);
  const file: StagedFile = {
    id: `document-${state.files.length + 1}`,
    storageKey: newDocumentKey(MIME),
    sha256: sha256Hex(bytes),
    mime: MIME,
    staging: status,
  };
  await staging.write(file.storageKey, bytes, MIME);
  state.files.push(file);
  return { file, bytes };
}

const settle = (
  storages: Partial<Pick<EvidenceStorages, "kept" | "staging">> = {},
  limit?: number,
) => settleStagedPhotos(prisma, { kept, staging, ...storages }, limit);

/** `storage` with some of its operations replaced. */
const withFault = <T extends LocalDocumentStorage>(
  storage: T,
  fault: Partial<StagingStorage>,
): T => ({
  ...storage,
  ...fault,
});
const broken = () => Promise.reject(new Error("the network is down"));

describe("使った写真を保管へ写す", () => {
  it("copies, checks, deletes the staged one and records it, once", async () => {
    const { file, bytes } = await staged("keeping");
    expect(await settle()).toEqual({ ok: true, kept: 1, discarded: 0, failed: 0 });
    expect(await kept.read(file.storageKey)).toEqual(bytes);
    expect(await staging.stat(file.storageKey)).toBeNull();
    expect(file.staging).toBeNull();
    expect(await settle()).toEqual({ ok: true, kept: 0, discarded: 0, failed: 0 });
  });

  it.each([
    // Where the run stops, and where the photo is then.
    ["before the copy", () => ({ kept: withFault(kept, { write: broken }) }), [false, true]],
    [
      "before the check of the copy",
      () => ({ kept: withFault(kept, { read: broken }) }),
      [true, true],
    ],
    [
      "before the delete",
      () => ({ staging: withFault(staging, { remove: broken }) }),
      [true, true],
    ],
    [
      "after the delete, before the record",
      () => {
        state.recordFails = true;
        return {};
      },
      [true, false],
    ],
  ] as const)("goes on after a run that stopped %s", async (_, fault, [inKept, inStaging]) => {
    const { file, bytes } = await staged("keeping");
    expect(await settle(fault())).toMatchObject({ ok: false, kept: 0, failed: 1 });
    expect(file.staging).toBe("keeping");
    expect((await kept.stat(file.storageKey)) !== null).toBe(inKept);
    expect((await staging.stat(file.storageKey)) !== null).toBe(inStaging);
    // The screens find it wherever it is.
    expect(await composeDocumentStorage(kept, staging).read(file.storageKey)).toEqual(bytes);

    state.recordFails = false;
    expect(await settle()).toMatchObject({ ok: true, kept: 1, failed: 0 });
    expect(await kept.read(file.storageKey)).toEqual(bytes);
    expect(await staging.stat(file.storageKey)).toBeNull();
    expect(file.staging).toBeNull();
  });

  it("deletes nothing when the staged photo does not match its SHA-256", async () => {
    const { file } = await staged("keeping");
    file.sha256 = sha256Hex(bytesOf("another photo"));
    expect(await settle()).toMatchObject({
      ok: false,
      failed: 1,
      error: expect.stringContaining("SHA-256") as unknown,
    });
    expect(await staging.stat(file.storageKey)).not.toBeNull();
    expect(await kept.stat(file.storageKey)).toBeNull();
    expect(file.staging).toBe("keeping");
  });

  it("deletes nothing when what is in the evidence bucket does not match", async () => {
    const { file, bytes } = await staged("keeping");
    await kept.write(file.storageKey, bytesOf("something else"), MIME);
    expect(await settle()).toMatchObject({ ok: false, failed: 1 });
    expect(await staging.read(file.storageKey)).toEqual(bytes);
    expect(file.staging).toBe("keeping");
  });

  it("accepts a copy that another run wrote at the same time", async () => {
    const { file, bytes } = await staged("keeping");
    const write = async (key: string, data: Uint8Array, mime: string) => {
      await kept.write(key, data, mime);
      throw new StoredFileExistsError(key);
    };
    expect(await settle({ kept: withFault(kept, { write }) })).toMatchObject({ ok: true, kept: 1 });
    expect(await kept.read(file.storageKey)).toEqual(bytes);
  });
});

describe("取り消した写真を消す", () => {
  it("deletes it, also after a run that stopped before the record", async () => {
    const { file } = await staged("discarding");
    state.recordFails = true;
    expect(await settle()).toMatchObject({ ok: false, failed: 1 });
    expect(await staging.stat(file.storageKey)).toBeNull();
    expect(file.staging).toBe("discarding");
    state.recordFails = false;
    expect(await settle()).toEqual({ ok: true, kept: 0, discarded: 1, failed: 0 });
    expect(file.staging).toBeNull();
    expect(await kept.stat(file.storageKey)).toBeNull();
  });

  it("is tried right after the cancel, and left to the job when that fails", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const { file } = await staged("discarding");
    state.storages = { kept, staging: withFault(staging, { remove: broken }) };
    await expect(deleteDiscardedPhoto(file.id)).resolves.toBeUndefined();
    expect(file.staging).toBe("discarding");
    state.storages = { kept, staging };
    await deleteDiscardedPhoto(file.id);
    expect(file.staging).toBeNull();
    expect(await staging.stat(file.storageKey)).toBeNull();
  });

  it("never touches a photo that is in use", async () => {
    const { file } = await staged("keeping");
    await deleteDiscardedPhoto(file.id);
    expect(await staging.stat(file.storageKey)).not.toBeNull();
    expect(file.staging).toBe("keeping");
  });
});

describe("使わなかったアップロード", () => {
  it("is deleted unless a document has it, and never fails the request", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const used = await staged("keeping");
    state.registered.add(used.file.storageKey);
    await removeUnusedPhoto(used.file.storageKey);
    expect(await staging.stat(used.file.storageKey)).not.toBeNull();

    const unused = newDocumentKey(MIME);
    await staging.write(unused, bytesOf("unused"), MIME);
    state.storages = { kept, staging: withFault(staging, { remove: broken }) };
    await expect(removeUnusedPhoto(unused)).resolves.toBeUndefined();
    state.storages = { kept, staging };
    await removeUnusedPhoto(unused);
    expect(await staging.stat(unused)).toBeNull();
  });
});

describe("ジョブ", () => {
  const context = { prisma, today: "2026-11-07" as const, startedAt: new Date() };

  it("goes on after a photo that fails, and reports it", async () => {
    const bad = await staged("keeping");
    bad.file.sha256 = sha256Hex(bytesOf("another photo"));
    const good = await staged("keeping");
    const cancelled = await staged("discarding");
    expect(await evidenceStagingJob(context)).toMatchObject({
      ok: false,
      kept: 1,
      discarded: 1,
      failed: 1,
      error: expect.stringContaining(bad.file.id) as unknown,
    });
    expect([bad.file.staging, good.file.staging, cancelled.file.staging]).toEqual([
      "keeping",
      null,
      null,
    ]);
  });

  it("handles a limited number of photos in one run", async () => {
    for (let index = 0; index < 3; index += 1) await staged("keeping");
    expect(await settle({}, 2)).toMatchObject({ kept: 2 });
    expect(await settle({}, 2)).toMatchObject({ kept: 1 });
  });

  it("does nothing without a staging storage", async () => {
    await staged("keeping");
    state.storages = { kept, staging: null, documents: kept };
    expect(await evidenceStagingJob(context)).toEqual({ skipped: true });
    expect(state.files[0]?.staging).toBe("keeping");
  });
});

describe("保管と仮置きを合わせた保存先", () => {
  it("is the evidence storage itself without a staging storage", () => {
    expect(composeDocumentStorage(kept, null)).toBe(kept);
  });

  it("reads from both and writes to the evidence storage only", async () => {
    const both = composeDocumentStorage(kept, staging);
    const { file, bytes } = await staged("keeping");
    const options = { mime: MIME, filename: "photo.jpg" };
    expect(await both.stat(file.storageKey)).toEqual({ byteSize: bytes.byteLength });
    expect(await both.read(file.storageKey)).toEqual(bytes);
    expect((await both.fileResponse(file.storageKey, options)).status).toBe(200);

    const key = newDocumentKey(MIME);
    await both.write(key, bytes, MIME);
    expect(await kept.stat(key)).not.toBeNull();
    expect(await staging.stat(key)).toBeNull();
    const target = await both.createUploadTarget({ key, mime: MIME, byteSize: 1 });
    expect(target.url).not.toContain("staging=");
    expect(both).not.toHaveProperty("remove");

    const missing = newDocumentKey(MIME);
    expect(await both.stat(missing)).toBeNull();
    await expect(both.read(missing)).rejects.toBeInstanceOf(StoredFileNotFoundError);
  });

  it("finds a photo that is moved while it looks", async () => {
    const { file, bytes } = await staged("keeping");
    const moving = withFault(staging, {
      async read(key) {
        await settle();
        return staging.read(key);
      },
    });
    expect(await composeDocumentStorage(kept, moving).read(file.storageKey)).toEqual(bytes);
  });

  describe("opening a file in the browser, with buckets that answer with a signed URL", () => {
    const options = { mime: MIME, filename: "架空.jpg" };
    const redirecting = <T extends LocalDocumentStorage>(storage: T, host: string) =>
      withFault(storage, {
        fileResponse: (key: string) =>
          Promise.resolve(
            new Response(null, { status: 302, headers: { Location: `https://${host}/${key}` } }),
          ),
      });

    it("sends the photo itself while it is in staging, also when it is moved meanwhile", async () => {
      const { file, bytes } = await staged("keeping");
      const moving = withFault(redirecting(staging, "staging.example.com"), {
        async stat(key) {
          const info = await staging.stat(key);
          await settle();
          return info;
        },
        async read(key) {
          await settle();
          return staging.read(key);
        },
      });
      const both = composeDocumentStorage(redirecting(kept, "kept.example.com"), moving);
      const response = await both.fileResponse(file.storageKey, options);
      expect(await staging.stat(file.storageKey)).toBeNull();
      expect(await kept.stat(file.storageKey)).not.toBeNull();
      expect(response.status).toBe(200);
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
      expect(Object.fromEntries(response.headers)).toEqual({
        "cache-control": "private, no-store",
        "content-disposition": `inline; filename*=UTF-8''${encodeURIComponent("架空.jpg")}`,
        "content-length": String(bytes.byteLength),
        "content-type": MIME,
        "x-content-type-options": "nosniff",
      });
    });

    it("redirects to the evidence bucket once the file is there", async () => {
      const { file, bytes } = await staged("keeping");
      // Written to the evidence bucket, not yet removed from staging.
      await kept.write(file.storageKey, bytes, MIME);
      const both = composeDocumentStorage(
        redirecting(kept, "kept.example.com"),
        redirecting(staging, "staging.example.com"),
      );
      const response = await both.fileResponse(file.storageKey, options);
      expect(response.status).toBe(302);
      expect(response.headers.get("Location")).toBe(`https://kept.example.com/${file.storageKey}`);
    });

    it("reports a file that is in neither", async () => {
      const both = composeDocumentStorage(redirecting(kept, "kept.example.com"), staging);
      await expect(both.fileResponse(newDocumentKey(MIME), options)).rejects.toBeInstanceOf(
        StoredFileNotFoundError,
      );
    });
  });

  it("passes on an error that is not about a missing file", async () => {
    const { file } = await staged("keeping");
    const both = composeDocumentStorage(withFault(kept, { read: broken }), staging);
    await expect(both.read(file.storageKey)).rejects.toThrow("the network is down");
  });

  it("signs local upload URLs of the two folders with different keys", async () => {
    const key = newDocumentKey(MIME);
    const target = await staging.createUploadTarget({ key, mime: MIME, byteSize: 1 });
    const url = new URL(target.url, "http://localhost:3000");
    expect(url.pathname).toBe(LOCAL_UPLOAD_PATH);
    expect(url.searchParams.get("staging")).toBe("1");
    expect(staging.verifyUpload(url.searchParams).ok).toBe(true);
    expect(kept.verifyUpload(url.searchParams).ok).toBe(false);
  });
});

describe("仮置きにするファイル", () => {
  it.each([
    ["image/jpeg", "camera", {}, true],
    ["image/heic", "upload", {}, true],
    ["image/heif", "upload", {}, true],
    // Mostly a screenshot: there is no paper to keep.
    ["image/png", "upload", {}, false],
    ["image/webp", "upload", {}, false],
    ["application/pdf", "upload", {}, false],
    ["text/csv", "upload", {}, false],
    ["image/jpeg", "email", {}, false],
    ["image/jpeg", "generated", {}, false],
    ["image/jpeg", "upload", { mailAttachmentOnly: true }, false],
    ["image/jpeg", "upload", { replacesEvidence: true }, false],
  ] as const)("%s from %s %o: %s", (mime, source, extra, expected) => {
    expect(isStagedUpload({ mime, source, ...extra })).toBe(expected);
  });
});

it("控えの PDF は先に別々のキーで書き、登録を実行した側のキーとハッシュだけを使う", async () => {
  const { registerDocument } = await import("@niho-finance/db");
  const write = vi.fn<LocalDocumentStorage["write"]>().mockResolvedValue(undefined);
  const storage = { write } as unknown as LocalDocumentStorage;
  const db = {} as Db.Db;
  const prepare = (bytes: Uint8Array) =>
    prepareDocument(
      db,
      {
        bytes,
        mime: "application/pdf",
        source: "generated",
        originalName: "架空の控え.pdf",
      },
      { actor: "system", storage },
    );
  const bytes = new TextEncoder().encode("%PDF-1.7\n架空の控え");
  const register = await prepare(bytes);
  await prepare(new TextEncoder().encode("%PDF-1.7\n別の控え"));
  const writes = write.mock.calls;
  expect(writes).toHaveLength(2);
  expect(writes[0]![0]).not.toEqual(writes[1]![0]);
  expect(registerDocument).not.toHaveBeenCalled();
  await register(db);
  expect(registerDocument).toHaveBeenCalledWith(
    db,
    expect.objectContaining({
      storageKey: writes[0]![0],
      sha256: sha256Hex(bytes),
    }),
    expect.anything(),
  );
  expect(write).toHaveBeenCalledTimes(2);
});
