import { SettingsError } from "@niho-finance/db";
import sharp from "sharp";

const MAX_BYTES = 256 * 1024;
const MAX_SIDE = 2048;
const OUTPUT_SIDE = 240;

/** Decode and re-encode the uploaded PNG so only the print image reaches the database. */
export async function normalizeInvoiceSeal(
  file: FormDataEntryValue | null,
  label = "電子印鑑",
): Promise<Buffer> {
  const field = "sealImage";
  if (!(file instanceof File) || file.size === 0) {
    throw new SettingsError(`${label}の画像を選んでください`, { field });
  }
  if (file.size > MAX_BYTES) {
    throw new SettingsError("256 KB 以下の画像を選んでください", { field });
  }

  const image = sharp(await file.arrayBuffer(), { limitInputPixels: MAX_SIDE ** 2 });
  try {
    const meta = await image.metadata();
    if (meta.format === "png" && meta.width <= MAX_SIDE && meta.height <= MAX_SIDE) {
      return await image
        .resize(OUTPUT_SIDE, OUTPUT_SIDE, { fit: "inside", withoutEnlargement: true })
        .png()
        .toBuffer();
    }
  } catch {
    // Sharp rejects malformed images and images above the pixel limit before decoding them.
  }
  throw new SettingsError("縦・横が 2048 px 以下の PNG 画像を選んでください", { field });
}
