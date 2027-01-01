import { createHash } from "node:crypto";
import { DEFAULT_BRAND_NAME } from "@niho-finance/ledger";
import { z } from "zod";
import { appendAuditLog, type Db } from "./audit";
import { requireCompanyRow } from "./settings-read";
import { lockSettings, runInTransaction } from "./transaction";
import type { WriteOptions } from "./company-write";

export { DEFAULT_BRAND_NAME };
export const DEFAULT_BRAND_COLOR = "#4b9e5e";

function luminance(rgb: number[]) {
  const [r, g, b] = rgb.map((value) => {
    const n = value / 255;
    return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
function hex(rgb: number[]) {
  return "#" + rgb.map((value) => Math.round(value).toString(16).padStart(2, "0")).join("");
}
export function brandColors(color: string | null) {
  if (!color || color === DEFAULT_BRAND_COLOR || !/^#[0-9a-f]{6}$/.test(color)) return undefined;
  const rgb = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
  if (1.05 / (luminance(rgb) + 0.05) < 3) return undefined;
  const soft = rgb.map((n) => Math.round(255 + (n - 255) * 0.12));
  const background = Math.min(
    luminance(soft),
    luminance([247, 247, 245]),
    luminance([239, 239, 237]),
  );
  let ink = rgb;
  while ((background + 0.05) / (luminance(ink) + 0.05) < 4.5)
    ink = ink.map((n) => Math.floor(n * 0.95));
  return { "--primary": color, "--primary-ink": hex(ink), "--primary-soft": hex(soft) };
}

export const brandingInput = z.strictObject({
  brandName: z
    .string()
    .trim()
    .refine(
      (name) => [...name].length <= 30 && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(name),
      "表示名は 30 字以内にしてください",
    ),
  brandColor: z
    .string()
    .toLowerCase()
    .refine(
      (color) => color === DEFAULT_BRAND_COLOR || !!brandColors(color),
      "白い文字が読みやすい色を選んでください",
    ),
  brandLogo: z
    .string()
    .regex(/^iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/)
    .nullable()
    .optional(),
});

export function logoHash(logo: string | null) {
  return logo && createHash("sha256").update(logo).digest("hex");
}
const selection = { brandName: true, brandColor: true, brandLogo: true } as const;
export async function getBranding(db: Db) {
  const row = await db.company.findFirst({ select: selection });
  return {
    name: row?.brandName ?? DEFAULT_BRAND_NAME,
    color: row?.brandColor ?? DEFAULT_BRAND_COLOR,
    logo: row?.brandLogo ? "/branding/logo?v=" + logoHash(row.brandLogo) : null,
  };
}
export async function saveBranding(db: Db, values: unknown, options: WriteOptions) {
  const inputValues = brandingInput.parse(values);
  await runInTransaction(db, async (tx) => {
    await lockSettings(tx, "company");
    const company = await requireCompanyRow(tx);
    const data = {
      brandName:
        inputValues.brandName && inputValues.brandName !== DEFAULT_BRAND_NAME
          ? inputValues.brandName
          : null,
      brandColor: inputValues.brandColor === DEFAULT_BRAND_COLOR ? null : inputValues.brandColor,
      brandLogo: inputValues.brandLogo === undefined ? company.brandLogo : inputValues.brandLogo,
    };
    if (
      data.brandName === company.brandName &&
      data.brandColor === company.brandColor &&
      data.brandLogo === company.brandLogo
    )
      return;
    await tx.company.update({ where: { id: company.id }, data });
    const audit = ({ brandName, brandColor, brandLogo }: typeof data) => ({
      brandName,
      brandColor,
      logoSha256: logoHash(brandLogo),
    });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "company.branding",
      entity: "company",
      entityId: company.id,
      before: audit(company),
      after: audit(data),
    });
  });
}
