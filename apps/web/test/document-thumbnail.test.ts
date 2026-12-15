import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import sharp from "sharp";
import { expect, it } from "vitest";
import { createDocumentThumbnail } from "../lib/documents/thumbnail";

it.each(["application/pdf", "image/png"])(
  "makes a separate bounded thumbnail from %s",
  async (mime) => {
    const original =
      mime === "application/pdf"
        ? await readFile(
            new URL("../../../packages/reader/fixtures/receipts/r08.pdf", import.meta.url),
          )
        : await sharp({ create: { width: 640, height: 480, channels: 3, background: "white" } })
            .png()
            .toBuffer();
    const hash = () => createHash("sha256").update(original).digest("hex");
    const before = hash();
    const result = await createDocumentThumbnail(original, mime);
    expect(result).not.toBeNull();
    const metadata = await sharp(result!).metadata();
    expect(metadata.format).toBe("webp");
    expect(Math.max(metadata.width, metadata.height)).toBe(320);
    expect(hash()).toBe(before);
  },
);
