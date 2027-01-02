import { SettingsError } from "@niho-finance/db";
import sharp from "sharp";

/** The sides of the PNG that is kept: larger pictures are scaled down to it. */
const SIDE = 512;

/** The uploaded logo as the PNG that is kept, or undefined when none was chosen. */
export async function normalizeBrandLogo(file: FormDataEntryValue | null) {
  // A file field left empty reaches the Server Action as a 0-byte file, named "undefined".
  if (file instanceof File && !file.size) return undefined;
  const field = "brandLogo";
  if (!(file instanceof File) || file.size > 10 * 1024 * 1024)
    throw new SettingsError("10 MB 以下の画像を選んでください", { field });
  const bytes = Buffer.from(await file.arrayBuffer());
  const png = bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"));
  const jpeg = bytes.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex"));
  const webp =
    bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
  if (png || jpeg || webp) {
    try {
      const logo = await sharp(bytes, { limitInputPixels: 50_000_000, failOn: "warning" })
        .rotate()
        .resize(SIDE, SIDE, { fit: "inside", withoutEnlargement: true })
        .png()
        .toBuffer();
      return logo.toString("base64");
    } catch {
      // A valid header can still precede a truncated image.
    }
  }
  throw new SettingsError("PNG・JPEG・WebP の画像を選んでください", { field });
}
