import { crc32, inflateRawSync } from "node:zlib";
import { Zip, ZipDeflate, ZipPassThrough } from "fflate";
import { OfficeError, invalid, large } from "./errors";

const limit = 100 * 1024 * 1024;
function encrypted(): never {
  throw new OfficeError("パスワードの付いたファイルは開けません");
}

export function unpack(bytes: Uint8Array) {
  if (bytes.length >= 8 && Buffer.from(bytes.subarray(0, 8)).toString("hex") === "d0cf11e0a1b11ae1")
    encrypted();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const short = (i: number) => view.getUint16(i, true);
  const long = (i: number) => view.getUint32(i, true);
  let end = bytes.length - 22;
  const min = Math.max(0, end - 65535);
  while (end >= min && (long(end) !== 0x06054b50 || end + 22 + short(end + 20) !== bytes.length))
    end--;
  if (end < min || long(end + 4) !== 0 || short(end + 8) !== short(end + 10)) invalid();
  const count = short(end + 10),
    start = long(end + 16);
  if (count > 10000) large();
  if (start + long(end + 12) !== end) invalid();
  const names = new Set<string>();
  const entries = [];
  let offset = start,
    total = 0;
  for (let i = 0; i < count; i++) {
    if (offset + 46 > end || long(offset) !== 0x02014b50 || short(offset + 34)) invalid();
    const flags = short(offset + 8),
      method = short(offset + 10),
      crc = long(offset + 16),
      size = long(offset + 20),
      length = long(offset + 24);
    if (flags & 65) encrypted();
    total += length;
    if (total > limit) large();
    const local = long(offset + 42),
      nameLength = short(offset + 28);
    const nameBytes = bytes.subarray(offset + 46, offset + 46 + nameLength);
    const name = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(nameBytes);
    const normalized = name.replaceAll("\\", "/").toLowerCase();
    if (normalized.split("/").at(-1) === "vbaproject.bin")
      throw new OfficeError("マクロの入ったファイルは開けません");
    if (
      !name ||
      normalized.includes("..") ||
      normalized.startsWith("/") ||
      names.has(normalized) ||
      name.includes("\0")
    )
      invalid();
    names.add(normalized);
    offset += 46 + nameLength + short(offset + 30) + short(offset + 32);
    if (
      local + 30 + nameLength > start ||
      long(local) !== 0x04034b50 ||
      short(local + 26) !== nameLength ||
      short(local + 8) !== method
    )
      invalid();
    if (short(local + 6) & 65) encrypted();
    if (
      short(local + 6) !== flags ||
      (!(flags & 8) &&
        (long(local + 14) !== crc || long(local + 18) !== size || long(local + 22) !== length))
    )
      invalid();
    if (!nameBytes.every((v, j) => v === bytes[local + 30 + j])) invalid();
    const data = local + 30 + nameLength + short(local + 28);
    if (data + size > start || ![0, 8].includes(method)) invalid();
    entries.push({ name, data, size, length, method, crc });
  }
  if (offset !== end) invalid();
  const files = new Map<string, Uint8Array>();
  let actual = 0;
  for (const { name, data, size, length, method, crc } of entries) {
    const compressed = bytes.subarray(data, data + size);
    let content: Uint8Array;
    try {
      content =
        method === 0
          ? compressed
          : inflateRawSync(compressed, { maxOutputLength: Math.min(limit - actual, length) + 1 });
    } catch (error) {
      if (
        length === limit - actual &&
        error instanceof Error &&
        "code" in error &&
        error.code === "ERR_BUFFER_TOO_LARGE"
      )
        large();
      return invalid();
    }
    actual += content.length;
    if (actual > limit) large();
    if (content.length !== length || crc32(content) !== crc) invalid();
    files.set(name, content);
  }
  return files;
}

export function pack(files: Map<string, Uint8Array>) {
  const chunks: Uint8Array[] = [];
  const zip = new Zip((err, data) => {
    if (err) throw err;
    chunks.push(data);
  });
  let total = 0;
  for (const [name, bytes] of files) {
    total += bytes.length;
    if (total > limit) large();
    const entry = /\.(png|jpe?g|gif|webp)$/i.test(name)
      ? new ZipPassThrough(name)
      : new ZipDeflate(name);
    zip.add(entry);
    entry.push(bytes, true);
  }
  zip.end();
  return Buffer.concat(chunks);
}
