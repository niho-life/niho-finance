import { OfficeError, invalid, large } from "./errors";
import { readExcel, writeExcel } from "./excel";
import { readWord } from "./word";
import { writeWord } from "./wordWrite";
import { readText, writeText } from "./text";
import { pack, unpack } from "./zip";
import type { OfficeBody, OfficeEdit, OfficeKind } from "./types";
export { OfficeError };
export { createWord, type DocImage, type DocNode } from "./docx";
export { createMarkdown } from "./markdown";
export { imageSize } from "./image-size";
export { tableCells } from "./table";
export { createExcel } from "./xlsx";
export type * from "./types";

function read<T>(bytes: Uint8Array, parse: () => T) {
  if (bytes.length > 20 * 1024 * 1024) large();
  try {
    return parse();
  } catch (error) {
    if (error instanceof OfficeError) throw error;
    if (error instanceof Error && "code" in error && error.code === "ERR_BUFFER_TOO_LARGE") large();
    return invalid();
  }
}

export function readOffice(kind: OfficeKind, bytes: Uint8Array): OfficeBody {
  return read(bytes, () => {
    if (kind === "csv" || kind === "text") return readText(kind, bytes);
    const files = unpack(bytes);
    return kind === "word" ? readWord(files).view : readExcel(files).body;
  });
}
export function writeOffice(kind: OfficeKind, original: Uint8Array, edit: OfficeEdit): Uint8Array {
  if (kind !== edit.kind) invalid();
  if (edit.kind === "text" || edit.kind === "csv") {
    const bytes = read(original, () => writeText(original, edit));
    if (bytes.length > 20 * 1024 * 1024) large();
    return bytes;
  }
  const files = read(original, () => unpack(original));
  const changed =
    edit.kind === "word"
      ? writeWord(
          files,
          edit.doc,
          read(original, () => readWord(files)),
        )
      : writeExcel(
          files,
          edit,
          read(original, () => readExcel(files)),
        );
  if (!changed) return original;
  const output = pack(files);
  readOffice(kind, output);
  return output;
}
