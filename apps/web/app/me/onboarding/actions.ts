"use server";

import { SELF_SERVICE_FILE_MAX_BYTES } from "@niho-finance/ledger";
import { getPrismaClient, saveOnboardingAttachment, saveOnboardingStep } from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { attemptPayroll } from "@/app/(app)/payroll/_lib/errors";
import { authorizeAction, selfServiceIdentity } from "@/lib/authz";
import type { ActionResult } from "@/lib/action-types";

export async function saveStepAction(values: unknown) {
  const denied = await authorizeAction("employee");
  if (denied) return denied;
  const user = await selfServiceIdentity();
  const result = await attemptPayroll(() =>
    saveOnboardingStep(getPrismaClient(), user.id, values, { actor: user.email }),
  );
  if (result.ok && result.data.status === "submitted") revalidatePath("/", "layout");
  return result;
}

export async function attachOnboardingFileAction(form: FormData): Promise<ActionResult> {
  const denied = await authorizeAction("employee");
  if (denied) return denied;
  const user = await selfServiceIdentity();
  const file = form.get("attachment");
  if (!(file instanceof File) || file.size === 0 || file.size > SELF_SERVICE_FILE_MAX_BYTES) {
    return { ok: false, error: "10 MB 以下の画像か PDF を選んでください", fieldErrors: {} };
  }
  return attemptPayroll(async () => {
    await saveOnboardingAttachment(
      getPrismaClient(),
      user.id,
      form.get("kind"),
      new Uint8Array(await file.arrayBuffer()),
      { actor: user.email },
    );
    return null;
  });
}

const results = z.object({
  results: z
    .array(z.object({ address1: z.string(), address2: z.string(), address3: z.string() }))
    .nullable(),
});

export async function findOnboardingAddressAction(
  postal: string,
): Promise<ActionResult<{ municipality: string; street: string }[]>> {
  const denied = await authorizeAction("employee");
  if (denied) return denied;
  const code = typeof postal === "string" ? postal.normalize("NFKC").replace(/[-\s]/g, "") : "";
  if (!/^\d{7}$/.test(code))
    return { ok: false, error: "郵便番号を 7 桁で入力してください", fieldErrors: {} };
  try {
    const url = new URL("https://zipcloud.ibsnet.co.jp/api/search");
    url.searchParams.set("zipcode", code);
    const found = await fetch(url, {
      signal: AbortSignal.timeout(3500),
      cache: "no-store",
      redirect: "error",
    });
    if (!found.ok) throw new Error("postal lookup");
    const candidates = results.parse(await found.json()).results ?? [];
    return {
      ok: true,
      data: candidates.map((row) => ({
        municipality: row.address1 + row.address2,
        street: row.address3,
      })),
    };
  } catch {
    return {
      ok: false,
      error: "郵便番号から住所を取得できません。住所を入力してください",
      fieldErrors: {},
    };
  }
}
