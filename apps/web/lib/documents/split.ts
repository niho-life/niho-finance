import { createHash } from "node:crypto";
import { DOCUMENT_MAX_BYTES } from "@niho-finance/ledger";
import {
  documentSplitSchema,
  pdfSplitBreaks,
  receiptBoxes,
  type DocumentSplit,
} from "@niho-finance/reader";
import { PDFDocument } from "pdf-lib";
import sharp from "sharp";
import { SettingsError } from "@niho-finance/db";
import { withDocumentPdf } from "./thumbnail";

export const MAX_PREVIEW_PAGES = 200;
const PIXEL_LIMIT = 50_000_000;

export async function guessDocumentSplit(
  bytes: Uint8Array,
  mime: string,
): Promise<DocumentSplit | null> {
  if (mime === "application/pdf") {
    return withDocumentPdf(bytes, async (pdf) => {
      const text: string[] = [];
      if (pdf.numPages < 2 || pdf.numPages > 30) return null;
      for (let number = 1; number <= pdf.numPages; number += 1) {
        const page = await pdf.getPage(number);
        const content = await page.getTextContent();
        text.push(
          content.items
            .slice(0, 50)
            .flatMap((item) => ("str" in item ? [item.str] : []))
            .join(" "),
        );
      }
      const breaks = pdfSplitBreaks(text);
      return breaks.length ? { kind: "pdf", breaks } : null;
    });
  }
  const { data, info } = await sharp(bytes, { limitInputPixels: PIXEL_LIMIT })
    .rotate()
    .resize(320, 320, { fit: "inside", withoutEnlargement: true })
    .flatten({ background: "#ffffff" })
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const boxes = receiptBoxes(data, info.width, info.height);
  return boxes.length ? { kind: "photo", boxes } : null;
}

export async function splitDocumentBytes(
  bytes: Uint8Array,
  mime: string,
  selection: DocumentSplit,
) {
  const split = documentSplitSchema.parse(selection);
  const outputs: { bytes: Uint8Array; mime: string; extension: string }[] = [];
  if (split.kind === "pdf") {
    if (mime !== "application/pdf") throw new SettingsError("PDF のページを選び直してください");
    const original = await PDFDocument.load(bytes);
    const total = original.getPageCount();
    if (total > MAX_PREVIEW_PAGES || split.breaks.some((page) => page > total)) {
      throw new SettingsError("分けるページを選び直してください");
    }
    const starts = [1, ...split.breaks, total + 1];
    for (const [index, first] of starts.slice(0, -1).entries()) {
      const last = starts[index + 1]!;
      const output = await PDFDocument.create();
      // Keep bytes stable if a request is retried.
      output.setCreationDate(new Date(0));
      output.setModificationDate(new Date(0));
      const pages = await output.copyPages(
        original,
        Array.from({ length: last - first }, (_, page) => first - 1 + page),
      );
      for (const page of pages) output.addPage(page);
      outputs.push({ bytes: await output.save(), mime: "application/pdf", extension: "pdf" });
    }
  } else {
    if (mime === "application/pdf") throw new SettingsError("PDF はページで分けてください");
    const photo = await sharp(bytes, { limitInputPixels: PIXEL_LIMIT })
      .rotate()
      .flatten({ background: "#ffffff" })
      .png()
      .toBuffer({ resolveWithObject: true });
    const { width, height } = photo.info;
    for (const box of split.boxes) {
      const left = Math.floor(box.x * width);
      const top = Math.floor(box.y * height);
      const right = Math.min(width, Math.ceil((box.x + box.width) * width));
      const bottom = Math.min(height, Math.ceil((box.y + box.height) * height));
      const cropped = await sharp(photo.data, { limitInputPixels: PIXEL_LIMIT })
        .extract({ left, top, width: right - left, height: bottom - top })
        .jpeg({ quality: 92 })
        .toBuffer();
      outputs.push({ bytes: cropped, mime: "image/jpeg", extension: "jpg" });
    }
  }
  return outputs.map((part) => {
    if (part.bytes.byteLength > DOCUMENT_MAX_BYTES)
      throw new SettingsError("分けた証憑が 20 MB を超えています");
    return { ...part, sha256: createHash("sha256").update(part.bytes).digest("hex") };
  });
}
