import { ApiError } from "./errors";
export async function readBytes(request: Request, limitMB: number): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let length = 0;
  if (request.body) {
    for await (const chunk of request.body as AsyncIterable<Uint8Array>) {
      length += chunk.byteLength;
      if (length > limitMB * 1024 * 1024) {
        throw new ApiError("payload_too_large", `本文は ${limitMB} MB までにしてください`);
      }
      chunks.push(chunk);
    }
  }
  return Buffer.concat(chunks);
}
