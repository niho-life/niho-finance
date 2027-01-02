import {
  LIBRARY_MISSING,
  LIBRARY_MAX_BYTES,
  libraryFormat,
  libraryNameProblem,
  SettingsError,
} from "@niho-finance/db";
import { getLibraryStorage } from "@niho-finance/storage";
import { isSafeLibraryKey } from "@niho-finance/storage/keys";
import { UNSUPPORTED_LIBRARY_FILE } from "@niho-finance/storage/library-mime";
import { z } from "zod";
import { selfServiceIdentity } from "@/lib/authz";
import { db, loadCompanyFeatures } from "@/lib/data";
import { ApiError, assertSameOrigin, handleApi } from "@/lib/documents/request";

const id = z.string().min(1).max(64);
const metadata = z.object({
  originalName: z.string().refine((s) => !libraryNameProblem(s), "ファイル名を確認してください"),
  byteSize: z.number().int().min(1).max(LIBRARY_MAX_BYTES),
  sha256: z.string().regex(/^[0-9a-f]{64}$/u),
  mime: z.string(),
});
const create = z.object({ parentId: id.nullable() });
const replace = z.object({ itemId: id, revision: z.number().int().nonnegative() });

export const prepareSchema = z.union([
  metadata.extend(create.shape).strict(),
  metadata.extend(replace.shape).strict(),
]);

const key = z.string().refine(isSafeLibraryKey);

export const completeSchema = z.union([
  metadata.extend({ ...create.shape, key }).strict(),
  metadata.extend({ ...replace.shape, key }).strict(),
]);

export function checkFormat({ originalName, mime }: z.infer<typeof metadata>) {
  const format = libraryFormat(originalName);
  if (!format) throw new ApiError(400, UNSUPPORTED_LIBRARY_FILE);
  if (format.mime !== mime) throw new ApiError(400, "ファイルの中身が形式と合いません");
}

export function libraryRequest(
  request: Request,
  fn: (
    database: Awaited<ReturnType<typeof db>>,
    user: Awaited<ReturnType<typeof selfServiceIdentity>>,
    storage: NonNullable<ReturnType<typeof getLibraryStorage>>,
  ) => Promise<Response>,
) {
  return handleApi(async () => {
    if (request.method !== "GET") assertSameOrigin(request);
    if (!(await loadCompanyFeatures()).library) throw new ApiError(404, LIBRARY_MISSING);
    const storage = getLibraryStorage();
    if (!storage) throw new ApiError(503, "資料には保管場所の設定が要ります");
    try {
      return await fn(await db(), await selfServiceIdentity("library"), storage);
    } catch (error) {
      if (error instanceof SettingsError && error.message === LIBRARY_MISSING)
        throw new ApiError(404, LIBRARY_MISSING);
      throw error;
    }
  });
}
