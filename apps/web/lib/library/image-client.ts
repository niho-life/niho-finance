import {
  errorOf,
  postJson,
  PUT_ERROR,
  send,
  sha256Hex,
  UploadFailure,
} from "../documents/upload-transport";

export const LIBRARY_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];
const MAX_BYTES = 10 * 1024 * 1024;

/** Stores an image of a document and gives the id the document keeps (40-library §9.5). */
export async function uploadLibraryImage(
  file: File,
  itemId: string,
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  if (!LIBRARY_IMAGE_TYPES.includes(file.type))
    return { ok: false, error: "画像は JPEG・PNG・WebP を入れられます" };
  if (!file.size || file.size > MAX_BYTES)
    return { ok: false, error: "画像は 1 枚 10 MB までです" };
  try {
    const body = {
      imageFor: itemId,
      originalName: file.name || "image",
      byteSize: file.size,
      mime: file.type,
      sha256: await sha256Hex(file),
    };
    const prepared = await postJson<{
      key: string;
      url: string;
      method: "PUT";
      headers: Record<string, string>;
    }>("/library/files/prepare", body);
    const put = await send(prepared.url, {
      method: prepared.method,
      headers: prepared.headers,
      body: file,
      credentials: "same-origin",
    });
    if (!put.ok) return { ok: false, error: await errorOf(put, PUT_ERROR) };
    const { id } = await postJson<{ id: string }>("/library/files/complete", {
      ...body,
      key: prepared.key,
    });
    return { ok: true, id };
  } catch (error) {
    return { ok: false, error: error instanceof UploadFailure ? error.message : PUT_ERROR };
  }
}
