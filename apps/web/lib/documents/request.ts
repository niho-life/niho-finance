import { ApiError } from "./origin";
import { SettingsError } from "@niho-finance/db";
import { type z, ZodError } from "zod";
import { toActionError } from "@/lib/action-result";
export { ApiError, assertSameOrigin } from "./origin";

/*
 * Shared parts of the documents API (13-documents §7): same-origin checks, JSON bodies validated
 * with the repository's Zod parts, and `{ error }` responses with owner-facing Japanese.
 */

const SHAPE_ERROR =
  "送信の形式が正しくありません。画面を読み込み直してから、もう一度試してください";
const UNEXPECTED_ERROR =
  "処理できませんでした。もう一度試してください。続くときは画面を読み込み直してください";

export const NO_STORE: Readonly<Record<string, string>> = { "Cache-Control": "no-store" };

export function jsonError(status: number, error: string): Response {
  return Response.json({ error }, { status, headers: NO_STORE });
}

function mediaType(request: Request): string | undefined {
  return request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
}

/** The JSON body parsed with `schema`; other content types are refused (415). */
export async function readJson<T>(request: Request, schema: z.ZodType<T>): Promise<T> {
  if (mediaType(request) !== "application/json") throw new ApiError(415, SHAPE_ERROR);
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    throw new ApiError(400, SHAPE_ERROR);
  }
  return schema.parse(body);
}

/**
 * The raw body when it is at most `limit` bytes; `null` as soon as it is longer (the rest is not
 * buffered).
 */
export async function readBodyBytes(
  request: Request,
  limit: number,
): Promise<Uint8Array<ArrayBuffer> | null> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  if (request.body) {
    const reader = request.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/**
 * Runs a handler: `ApiError` → its status, `SettingsError` / `ZodError` → 400 with the owner-facing
 * message, anything else → 500 with a generic one (logged).
 */
export async function handleApi(run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof ApiError) return jsonError(error.status, error.message);
    if (error instanceof SettingsError || error instanceof ZodError) {
      return jsonError(400, toActionError(error).error);
    }
    console.error("[niho-finance] file API failed", error);
    return jsonError(500, UNEXPECTED_ERROR);
  }
}
