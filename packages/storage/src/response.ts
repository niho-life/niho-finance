import { contentDisposition } from "./keys";
import { FILE_RESPONSE_HEADERS } from "./types";

/** The bytes of a file for the browser. A mail original is a download, everything else opens. */
export function fileBytesResponse(
  bytes: Uint8Array<ArrayBuffer>,
  { mime, filename }: { mime: string; filename: string },
): Response {
  return new Response(bytes, {
    status: 200,
    headers: {
      ...FILE_RESPONSE_HEADERS,
      "Content-Type": mime,
      "Content-Length": String(bytes.byteLength),
      "Content-Disposition": contentDisposition(
        mime === "message/rfc822" ? "attachment" : "inline",
        filename,
      ),
    },
  });
}
