import { MAX_IMAGE_BYTES, ReaderError } from "@niho-finance/reader";
import sharp from "sharp";

/** The longest side of the copy sent for reading (20-reader §2.3). */
export const READING_IMAGE_MAX_SIDE = 2_576;

/**
 * A copy of a large image for the provider: upright, at most `READING_IMAGE_MAX_SIDE` on the long
 * side, JPEG. The stored file is not touched. `too_large` when it cannot be made.
 */
export async function shrinkImageForReading(
  bytes: Uint8Array,
): Promise<{ bytes: Uint8Array; mime: "image/jpeg" }> {
  let shrunk: Uint8Array;
  try {
    shrunk = await sharp(bytes)
      .rotate()
      .resize({
        width: READING_IMAGE_MAX_SIDE,
        height: READING_IMAGE_MAX_SIDE,
        fit: "inside",
        withoutEnlargement: true,
      })
      .flatten({ background: "#ffffff" })
      .jpeg({ quality: 85 })
      .toBuffer();
  } catch {
    throw new ReaderError("too_large");
  }
  if (shrunk.byteLength > MAX_IMAGE_BYTES) throw new ReaderError("too_large");
  return { bytes: shrunk, mime: "image/jpeg" };
}
