import {
  libraryFormat,
  libraryNameProblem,
  LIBRARY_MAX_BYTES,
} from "@niho-finance/db/library-rules";
import {
  sha256Hex,
  send,
  postJson,
  errorOf,
  PUT_ERROR,
  UploadFailure,
  type UploadState,
} from "../documents/upload-transport";

export async function uploadLibraryFile(
  file: File,
  target: { parentId: string | null } | { itemId: string; revision: number },
  onState?: (state: UploadState) => void,
): Promise<{ outcome: "saved"; id: string } | { outcome: "error"; message: string }> {
  const format = libraryFormat(file.name);
  const problem = libraryNameProblem(file.name);
  if (problem) return { outcome: "error", message: problem };
  if (!format) return { outcome: "error", message: "この形式のファイルは置けません" };
  if (!file.size || file.size > LIBRARY_MAX_BYTES)
    return { outcome: "error", message: "ファイルは1バイトから50 MBまでです" };
  try {
    onState?.("hashing");
    const sha256 = await sha256Hex(file);
    const body = {
      ...target,
      originalName: file.name,
      byteSize: file.size,
      mime: format.mime,
      sha256,
    };
    const prepared = await postJson<{
      key: string;
      url: string;
      method: "PUT";
      headers: Record<string, string>;
    }>("/library/files/prepare", body);
    onState?.("uploading");
    const put = await send(prepared.url, {
      method: prepared.method,
      headers: prepared.headers,
      body: file,
      credentials: "same-origin",
    });
    if (!put.ok) return { outcome: "error", message: await errorOf(put, PUT_ERROR) };
    onState?.("registering");
    const { id } = await postJson<{ id: string }>("/library/files/complete", {
      ...body,
      key: prepared.key,
    });
    return { outcome: "saved", id };
  } catch (error) {
    return {
      outcome: "error",
      message: error instanceof UploadFailure ? error.message : PUT_ERROR,
    };
  }
}
