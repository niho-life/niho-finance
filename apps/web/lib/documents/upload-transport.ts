import type { ApiErrorBody } from "./api-types";

export type UploadState = "hashing" | "uploading" | "registering";

const NETWORK_ERROR = "送信できませんでした。通信を確かめてもう一度試してください";
const READ_ERROR = "ファイルを読めませんでした。ファイルを選び直してください";
const INSECURE_ERROR =
  "この接続ではファイルを確かめられません。https のアドレス（または localhost）で開き直してください";
export const SERVER_ERROR =
  "処理できませんでした。もう一度試してください。続くときは画面を読み込み直してください";
export const PUT_ERROR =
  "ファイルを送信できませんでした。もう一度試してください。続くときは画面を読み込み直してください";

export class UploadFailure extends Error {}

/** SHA-256 of the file as 64 lower-case hex digits (`crypto.subtle`: https or localhost only). */
export async function sha256Hex(file: Blob): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new UploadFailure(INSECURE_ERROR);
  let bytes: ArrayBuffer;
  try {
    bytes = await file.arrayBuffer();
  } catch {
    throw new UploadFailure(READ_ERROR);
  }
  const digest = new Uint8Array(await subtle.digest("SHA-256", bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The server's `{ error }`, or `fallback` when the body is not one (e.g. GCS's XML errors). */
export async function errorOf(response: Response, fallback: string): Promise<string> {
  try {
    const body = (await response.json()) as Partial<ApiErrorBody> | null;
    if (body && typeof body.error === "string" && body.error !== "") return body.error;
  } catch {
    // Not JSON.
  }
  return fallback;
}

export async function send(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch {
    throw new UploadFailure(NETWORK_ERROR);
  }
}

export async function postJson<T>(url: string, body: unknown): Promise<T> {
  const response = await send(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    credentials: "same-origin",
  });
  if (!response.ok) throw new UploadFailure(await errorOf(response, SERVER_ERROR));
  try {
    return (await response.json()) as T;
  } catch {
    throw new UploadFailure(SERVER_ERROR);
  }
}
