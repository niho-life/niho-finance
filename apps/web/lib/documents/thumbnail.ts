import { createRequire } from "node:module";
import path from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import sharp from "sharp";
import type { PDFDocumentProxy } from "pdfjs-dist";

const SIZE = 320;
const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"]);

export function canThumbnail(mime: string): boolean {
  return IMAGE_TYPES.has(mime) || mime === "application/pdf";
}

export async function withDocumentPdf<T>(
  bytes: Uint8Array,
  read: (document: PDFDocumentProxy) => Promise<T>,
) {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const require = createRequire(import.meta.url);
  const root = path.dirname(require.resolve("pdfjs-dist/package.json"));
  const task = getDocument({
    data: new Uint8Array(bytes),
    cMapUrl: path.join(root, "cmaps") + path.sep,
    standardFontDataUrl: path.join(root, "standard_fonts") + path.sep,
    wasmUrl: path.join(root, "wasm") + path.sep,
    useWorkerFetch: false,
    canvasMaxAreaInBytes: 16 * 1024 * 1024,
    maxImageSize: 32_000_000,
  });
  try {
    return await read(await task.promise);
  } finally {
    await task.destroy();
  }
}

export async function createDocumentThumbnail(
  bytes: Uint8Array,
  mime: string,
  options: { page?: number; size?: number } = {},
): Promise<Uint8Array<ArrayBuffer> | null> {
  const size = options.size ?? SIZE;
  if (mime === "application/pdf")
    return withDocumentPdf(bytes, async (document) => {
      const page = await document.getPage(options.page ?? 1);
      const original = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({
        scale: size / Math.max(original.width, original.height),
      });
      const canvas = createCanvas(
        Math.max(1, Math.ceil(viewport.width)),
        Math.max(1, Math.ceil(viewport.height)),
      );
      await page.render({ canvas: canvas as unknown as HTMLCanvasElement, viewport }).promise;
      return new Uint8Array(await canvas.encode("webp"));
    });
  if (!IMAGE_TYPES.has(mime)) return null;
  const image = await sharp(Buffer.from(bytes), { limitInputPixels: 50_000_000 })
    .rotate()
    .resize(size, size, { fit: "inside", withoutEnlargement: true })
    .webp()
    .toBuffer();
  return new Uint8Array(image);
}
