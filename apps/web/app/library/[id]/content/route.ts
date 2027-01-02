import { createHash } from "node:crypto";
import {
  discardLibraryUpload,
  libraryEditor,
  libraryFile,
  LibraryVersionMoved,
  LIBRARY_EDIT_MAX_BYTES,
  LIBRARY_MISSING,
  reserveLibraryUpload,
  saveLibraryFileEdit,
} from "@niho-finance/db";
import { OfficeError, readOffice, writeOffice } from "@niho-finance/office";
import type { WordNode } from "@niho-finance/office/types";
import { StoredFileNotFoundError } from "@niho-finance/storage";
import { newLibraryKey } from "@niho-finance/storage/keys";
import { libraryMime } from "@niho-finance/storage/library-mime";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { authorizeRoute } from "@/lib/authz";
import { ApiError, NO_STORE, readBodyBytes } from "@/lib/documents/request";
import { libraryRequest } from "../../files/request";

const index = z.number().int().nonnegative();
const input = z.strictObject({
  versionId: z.string().min(1).max(64),
  edit: z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("word"),
      doc: z.strictObject({
        type: z.literal("doc"),
        content: z.array(
          z.custom<WordNode>((v) => typeof v === "object" && v !== null && !Array.isArray(v)),
        ),
      }),
    }),
    z.strictObject({
      kind: z.literal("excel"),
      cells: z.array(
        z.strictObject({ sheet: z.string().min(1), row: index, column: index, value: z.string() }),
      ),
    }),
    z.strictObject({
      kind: z.literal("csv"),
      columns: z.array(index.nullable()),
      rows: z.array(
        z.strictObject({ from: index.nullable(), cells: z.array(z.string()).nullable() }),
      ),
    }),
    z.strictObject({ kind: z.literal("text"), text: z.string() }),
  ]),
});
async function payload(request: Request) {
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") throw new ApiError(403, "アプリの画面から操作してください");
  if (
    request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json"
  )
    throw new ApiError(415, "送信の形式が正しくありません");
  const bytes = await readBodyBytes(request, 12 * 1024 * 1024);
  if (!bytes) throw new ApiError(413, "送信できるのは12 MBまでです");
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new ApiError(400, "送信の形式が正しくありません");
  }
  return input.parse(body);
}
function checkSize(size: number | null) {
  if (size === null || size > LIBRARY_EDIT_MAX_BYTES)
    throw new ApiError(422, "大きすぎるため、ここでは開けません");
}

type Context = RouteContext<"/library/[id]/content">;

function content(request: Request, params: Context["params"]) {
  return libraryRequest(request, async (db, user, storage) => {
    const { id } = await params;
    const post = request.method === "POST" ? await payload(request) : null;
    const file = await libraryFile(
      db,
      user,
      id,
      post ? undefined : (new URL(request.url).searchParams.get("version") ?? undefined),
    );
    const kind = file && libraryEditor(file.name);
    if (!file || !kind) throw new ApiError(404, LIBRARY_MISSING);
    const { versionId, canEdit, name } = file;
    if (post && !canEdit) throw new ApiError(404, LIBRARY_MISSING);
    if (post && versionId !== post.versionId)
      throw new ApiError(409, new LibraryVersionMoved().message);
    checkSize(file.byteSize);
    try {
      const original = await storage.read(file.storageKey);
      checkSize(original.length);
      if (!post)
        return Response.json(
          { versionId, canEdit, body: readOffice(kind, original) },
          { headers: NO_STORE },
        );
      if (post.edit.kind !== kind) throw new ApiError(400, "送信の形式が正しくありません");
      const bytes = writeOffice(kind, original, post.edit);
      if (bytes === original) return Response.json({ versionId }, { headers: NO_STORE });
      if (!bytes.length) throw new ApiError(422, "空のファイルは保存できません");
      checkSize(bytes.length);
      const mime = libraryMime(name, bytes);
      const storageKey = newLibraryKey();
      await reserveLibraryUpload(db, user, storageKey, { itemId: id, versionId });
      let saved;
      try {
        await storage.write(storageKey, bytes, mime);
        saved = await saveLibraryFileEdit(
          db,
          user,
          id,
          {
            storageKey,
            originalName: name,
            mime,
            byteSize: bytes.length,
            sha256: createHash("sha256").update(bytes).digest("hex"),
          },
          versionId,
        );
      } catch (error) {
        await discardLibraryUpload(db, user, storageKey, (key) => storage.remove(key));
        throw error;
      }
      revalidatePath("/library", "layout");
      return Response.json(saved, { headers: NO_STORE });
    } catch (error) {
      if (error instanceof StoredFileNotFoundError) throw new ApiError(404, LIBRARY_MISSING);
      if (error instanceof LibraryVersionMoved) throw new ApiError(409, error.message);
      if (error instanceof OfficeError) throw new ApiError(422, error.message);
      throw error;
    }
  });
}

export async function GET(request: Request, { params }: Context) {
  const denied = await authorizeRoute("library", { json: true });
  if (denied) return denied;
  return content(request, params);
}

export async function POST(request: Request, { params }: Context) {
  const denied = await authorizeRoute("library", { json: true });
  if (denied) return denied;
  return content(request, params);
}
