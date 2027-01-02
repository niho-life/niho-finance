// Requires features: library
import { createHash } from "node:crypto";
import { z } from "zod";
import {
  libraryApiList,
  libraryApiWrite,
  libraryExportItem,
  recordLibraryExport,
  libraryNameProblem,
  LIBRARY_MISSING,
  SettingsError,
  type Db,
  type LibraryUser,
  type Tx,
} from "@niho-finance/db";
import { getLibraryStorage, StoredFileNotFoundError } from "@niho-finance/storage";
import { newLibraryKey } from "@niho-finance/storage/keys";
import { exportLibrary } from "@niho-finance/storage/library-export";
import { libraryMime } from "@niho-finance/storage/library-mime";
import { ApiError } from "../errors";
import { base64Content as content, pageInput, pageOf, pageOutput } from "../fields";
import { defineOperation, type OperationContext, type OperationGroup } from "../operation";
import { libraryResource } from "../resources";
import { missing } from "./books";

const read = {
  feature: "library",
  access: "viewer",
  method: "GET",
  scope: "library:read",
} as const;
const write = {
  feature: "library",
  access: "accountant",
  method: "POST",
  scope: "library:write",
  entity: "library",
  status: 201,
} as const;
const MAX_BYTES = 10 * 1024 * 1024;
const id = z.string().min(1).max(64);
const name = z
  .string()
  .refine((value) => !libraryNameProblem(value), "資料の名前を確認してください");
const target = { folderId: id.optional(), customerId: id.optional(), dealId: id.optional() };
const oneTarget = ({
  folderId,
  customerId,
  dealId,
}: {
  folderId?: string | undefined;
  customerId?: string | undefined;
  dealId?: string | undefined;
}) => [folderId, customerId, dealId].filter(Boolean).length <= 1;
const message = "フォルダ・顧客・案件のどれか一つを指定してください";
const summary = z.object({
  id,
  name: z.string(),
  kind: z.enum(["doc", "sheet", "link", "file", "folder"]),
});
async function reader(db: Db, context: OperationContext): Promise<LibraryUser> {
  const { keyId, integrationId, actor, scopes } = context;
  const email = keyId
    ? (
        await db.integrationKey.findFirst({
          where: { id: keyId, integrationId },
          select: { createdBy: true },
        })
      )?.createdBy
    : actor;
  if (!email) return missing();
  const user = await db.user.findUnique({ where: { email }, select: { id: true, role: true } });
  if (!user) return missing();
  if (!keyId) return { ...user, active: true, customers: false, payslipOnly: false };
  return {
    id: user.id,
    role: "employee",
    active: true,
    payslipOnly: false,
    apiActor: actor,
    customers: scopes.some((s) => s === "deals:read" || s === "deals:write"),
  };
}

const list = defineOperation({
  ...read,
  name: "library.list",
  summary: "資料の一覧と検索",
  path: "/library",
  input: z
    .strictObject({ ...pageInput, ...target, q: z.string().optional() })
    .refine(oneTarget, message),
  output: pageOutput(summary.extend({ updatedAt: z.iso.datetime() })),
  async run(db, input, context) {
    const rows = await libraryApiList(db, await reader(db, context), input);
    if (!rows) return missing();
    const page = pageOf(rows, { limit: input.limit }, (item) => item.id);
    return {
      ...page,
      items: page.items.map((row) => ({ ...row, updatedAt: row.updatedAt.toISOString() })),
    };
  },
});
const get = defineOperation({
  ...read,
  name: "library.get",
  summary: "資料の詳細",
  path: "/library/{id}",
  input: z.strictObject({ id }),
  output: summary.extend({
    body: z.json().optional(),
    url: z.string().nullable().optional(),
    mime: z.string().optional(),
    byteSize: z.int().nullable().optional(),
  }),
  async run(db, { id }, context) {
    const item = await libraryExportItem(db, await reader(db, context), id);
    if (!item) return missing();
    const base = { id, name: item.name, kind: item.kind };
    if (item.kind === "doc" || item.kind === "sheet") return { ...base, body: item.body };
    if (item.kind === "file") return { ...base, mime: item.mime, byteSize: item.byteSize };
    return { ...base, url: item.url };
  },
});
const file = defineOperation({
  ...read,
  conflict: true,
  name: "library.file",
  summary: "資料のファイルを取得",
  path: "/library/{id}/file",
  input: z.strictObject({ id, format: z.enum(["docx", "md", "xlsx", "csv"]).optional() }),
  output: z.object({ fileName: z.string(), mime: z.string(), content: z.base64() }),
  async run(db, { id, format }, context) {
    const user = await reader(db, context);
    const item = await libraryExportItem(db, user, id);
    if (!item) return missing();
    // The answer is one JSON, and the server that sends it holds all of it.
    if (item.kind === "file" && (item.byteSize ?? 0) > MAX_BYTES)
      throw new ApiError("conflict", "10 MB を越えるファイルは画面からダウンロードしてください");
    const storage = getLibraryStorage();
    if (!storage) throw new ApiError("conflict", "資料の保管先を設定してください");
    try {
      const result = await exportLibrary(item, format ?? "", (key) => storage.read(key));
      if (!result) throw new ApiError("invalid_request", "資料に合う形式を指定してください");
      await recordLibraryExport(db, user, [id], format ?? "file", 1);
      return {
        fileName: result.name,
        mime: result.mime,
        content: Buffer.from(result.bytes).toString("base64"),
      };
    } catch (error) {
      if (error instanceof StoredFileNotFoundError) return missing();
      throw error;
    }
  },
});

async function save(
  tx: Tx,
  input: { id?: string; name: string; content?: string },
  context: OperationContext,
) {
  const user = await reader(tx, context);
  try {
    if (input.content === undefined) return await libraryApiWrite(tx, user, input);
    const bytes = Buffer.from(input.content, "base64");
    if (bytes.length > MAX_BYTES)
      throw new ApiError("payload_too_large", "ファイルは 10 MB までにしてください");
    const mime = libraryMime(input.name, bytes);
    const storage = getLibraryStorage();
    if (!storage) throw new ApiError("conflict", "資料の保管先を設定してください");
    const storageKey = newLibraryKey(context.now);
    const result = await libraryApiWrite(tx, user, input, {
      storageKey,
      mime,
      byteSize: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      originalName: input.name,
    });
    await storage.write(storageKey, bytes, mime);
    return result;
  } catch (error) {
    if (error instanceof SettingsError && error.message === LIBRARY_MISSING) return missing();
    throw error;
  }
}
const upload = { ...write, bodyLimitMB: 14, output: z.object({ id }), run: save };
const add = defineOperation({
  ...upload,
  name: "library.addFile",
  summary: "資料にファイルを置く",
  path: "/library/files",
  input: z
    .strictObject({
      ...target,
      name,
      content: content.describe("base64、元のファイルは 10 MB まで"),
    })
    .refine(oneTarget, message),
});
const version = defineOperation({
  ...upload,
  name: "library.addVersion",
  summary: "資料に新しい版を足す",
  path: "/library/{id}/versions",
  input: z.strictObject({ id, name, content }),
});
const folder = defineOperation({
  ...write,
  name: "library.createFolder",
  summary: "資料のフォルダを作る",
  path: "/library/folders",
  input: z.strictObject({ folderId: target.folderId, name }),
  output: z.object({ id }),
  run: save,
});
export const libraryOperations = {
  resource: libraryResource.resource,
  label: libraryResource.label,
  operations: [list, get, file, add, version, folder],
} as const satisfies OperationGroup;
