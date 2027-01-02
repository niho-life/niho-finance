import { contentDisposition } from "./keys";
import { FILE_RESPONSE_HEADERS } from "./types";

/** The bytes of a file for the browser. A mail original is a download, everything else opens. */
export function fileBytesResponse(
  bytes: Uint8Array<ArrayBuffer>,
  { mime, filename, inline }: { mime: string; filename: string; inline?: boolean },
): Response {
  return new Response(bytes, {
    status: 200,
    headers: {
      ...FILE_RESPONSE_HEADERS,
      "Content-Type": mime,
      "Content-Length": String(bytes.byteLength),
      "Content-Disposition": contentDisposition(
        inline === false || mime === "message/rfc822" ? "attachment" : "inline",
        filename,
      ),
    },
  });
}
