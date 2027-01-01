import { getBranding, SettingsError } from "@niho-finance/db";
import { cache } from "react";
import sharp from "sharp";
import { db } from "./data";

export const loadBranding = cache(async () => getBranding(await db()));

export async function normalizeBrandLogo(file: FormDataEntryValue | null) {
  if (file instanceof File && file.size === 0 && !file.name) return undefined;
  const field = "brandLogo";
  if (!(file instanceof File) || file.size > 200 * 1024 || !file.size)
    throw new SettingsError("200 KB 以下の画像を選んでください", { field });
  const bytes = Buffer.from(await file.arrayBuffer());
  const png = bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"));
  const jpeg = bytes.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex"));
  const webp =
    bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
  if (png || jpeg || webp) {
    try {
      const image = sharp(bytes, { limitInputPixels: 1024 ** 2, failOn: "warning" });
      const meta = await image.metadata();
      if (
        meta.width <= 1024 &&
        meta.height <= 1024 &&
        ["png", "jpeg", "webp"].includes(meta.format)
      ) {
        return (await image.rotate().png().toBuffer()).toString("base64");
      }
    } catch {
      // A valid header can still precede a truncated image.
    }
  }
  throw new SettingsError("縦・横が 1024 px 以下の PNG・JPEG・WebP を選んでください", { field });
}
