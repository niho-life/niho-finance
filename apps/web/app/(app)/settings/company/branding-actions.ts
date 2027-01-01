"use server";
import { DEFAULT_BRAND_COLOR, getPrismaClient, saveBranding } from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { attempt } from "@/lib/action-result";
import type { ActionResult } from "@/lib/action-types";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";
import { normalizeBrandLogo } from "@/lib/brand-logo";

export async function saveBrandingAction(form: FormData): Promise<ActionResult> {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  const result = await attempt(async () =>
    saveBranding(
      getPrismaClient(),
      form.get("reset") === "yes"
        ? { brandName: "", brandColor: DEFAULT_BRAND_COLOR, brandLogo: null }
        : {
            brandName: form.get("brandName"),
            brandColor: form.get("brandColor"),
            brandLogo: await normalizeBrandLogo(form.get("brandLogo")),
          },
      { actor: await actor() },
    ),
  );
  if (!result.ok) return result;
  // Every screen shows the name, the logo and the color.
  revalidatePath("/", "layout");
  return { ok: true, data: null };
}
