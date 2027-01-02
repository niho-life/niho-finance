import { createHash } from "node:crypto";
import { SettingsError } from "@niho-finance/db";
import { libraryFormat, LIBRARY_MAX_BYTES } from "@niho-finance/db/library-rules";
import { sniffDocumentMime } from "./mime";
import type { DocumentStorage } from "./types";

export const UNSUPPORTED_LIBRARY_FILE = "この形式のファイルは置けません";
const MISMATCH = "ファイルの中身が形式と合いません";
const MACRO = "マクロの入ったファイルは置けません";

function mismatch(): never {
  throw new SettingsError(MISMATCH);
}

function zipNames(bytes: Buffer) {
  // EOCD + at most 65535 bytes of comment. Do not read or expand entry contents.
  let end = bytes.length - 22;
  const min = Math.max(0, end - 65535);
  while (
    end >= min &&
    (bytes.readUInt32LE(end) !== 0x06054b50 ||
      end + 22 + bytes.readUInt16LE(end + 20) !== bytes.length)
  )
    end--;
  if (end < min || bytes.readUInt32LE(end + 4) !== 0) mismatch();
  const count = bytes.readUInt16LE(end + 10);
  const size = bytes.readUInt32LE(end + 12);
  let offset = bytes.readUInt32LE(end + 16);
  if (
    count !== bytes.readUInt16LE(end + 8) ||
    count > 10000 ||
    size > 4 * 1024 * 1024 ||
    offset + size !== end
  )
    mismatch();
  const names: string[] = [];
  for (let i = 0; i < count; i++) {
    if (offset + 46 > end || bytes.readUInt32LE(offset) !== 0x02014b50) mismatch();
    const length = bytes.readUInt16LE(offset + 28);
    const extra = bytes.readUInt16LE(offset + 30);
    const comment = bytes.readUInt16LE(offset + 32);
    const local = bytes.readUInt32LE(offset + 42);
    if (
      !length ||
      offset + 46 + length + extra + comment > end ||
      local + 30 + length > bytes.length ||
      bytes.readUInt32LE(local) !== 0x04034b50 ||
      bytes.readUInt16LE(local + 26) !== length
    )
      mismatch();
    const name = bytes.subarray(offset + 46, offset + 46 + length);
    if (!name.equals(bytes.subarray(local + 30, local + 30 + length))) mismatch();
    names.push(name.toString("latin1").replaceAll("\\", "/").toLowerCase());
    offset += 46 + length + extra + comment;
  }
  if (offset !== end) mismatch();
  return names;
}

const OFFICE = { docx: "word/", xlsx: "xl/", pptx: "ppt/" } as const;
const LEGACY = { doc: "WordDocument", xls: "Workbook", ppt: "PowerPoint Document" } as const;

export function libraryMime(name: string, bytes: Uint8Array) {
  const format = libraryFormat(name);
  if (!format) throw new SettingsError(UNSUPPORTED_LIBRARY_FILE);
  const extension = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (extension in OFFICE || extension === "zip") {
    const names = zipNames(data);
    if (names.some((n) => n.split("/").at(-1) === "vbaproject.bin")) throw new SettingsError(MACRO);
    const roots = Object.values(OFFICE).filter((prefix) => names.some((n) => n.startsWith(prefix)));
    const expected = OFFICE[extension as keyof typeof OFFICE];
    if (
      expected
        ? roots.length !== 1 || roots[0] !== expected
        : roots.length && names.includes("[content_types].xml")
    )
      mismatch();
  } else if (extension in LEGACY) {
    if (!data.subarray(0, 8).equals(Buffer.from("d0cf11e0a1b11ae1", "hex"))) mismatch();
    if (data.includes(Buffer.from("_VBA_PROJECT", "utf16le"))) throw new SettingsError(MACRO);
    const stream = LEGACY[extension as keyof typeof LEGACY];
    if (
      !data.includes(Buffer.from(stream, "utf16le")) &&
      !(extension === "xls" && data.includes(Buffer.from("Book", "utf16le")))
    )
      mismatch();
  } else {
    const sniffed = sniffDocumentMime(bytes);
    // Text in UTF-8 or Shift_JIS, which is what Excel saves a CSV as.
    if (sniffed !== (format.view === "text" ? "text/csv" : format.mime)) mismatch();
  }
  return format.mime;
}

export async function verifyLibraryFile(
  storage: DocumentStorage,
  expected: { key: string; originalName: string; sha256: string; byteSize: number; mime: string },
) {
  const { key, originalName, byteSize, sha256, mime } = expected;
  if (
    byteSize < 1 ||
    byteSize > LIBRARY_MAX_BYTES ||
    (await storage.stat(key))?.byteSize !== byteSize
  )
    mismatch();
  const bytes = await storage.read(key);
  if (
    bytes.byteLength !== byteSize ||
    createHash("sha256").update(bytes).digest("hex") !== sha256.toLowerCase() ||
    libraryMime(originalName, bytes) !== mime
  )
    mismatch();
  return { storageKey: key, originalName, byteSize, sha256: sha256.toLowerCase(), mime };
}
