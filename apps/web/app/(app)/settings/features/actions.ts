"use server";
import { redirect } from "next/navigation";
import { features } from "@/features";
import { stepHref } from "@/app/setup/steps";
import type { ActionResult } from "@/lib/action-types";

import {
  getPrismaClient,
  createCompany,
  updateCompany,
  getCompany,
  runInTransaction,
  type CompanyInput,
  isCompanyFeatureKey,
  setCompanyFeature,
  SettingsError,
} from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { attempt, formInput } from "@/lib/action-result";
import { appEnv } from "@/lib/env";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";
import { keepUntouched, toCompanyFormValues } from "@/lib/form-values";

export async function setCompanyFeatureAction(key: string, enabled: boolean) {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  return attempt(async () => {
    if (!isCompanyFeatureKey(key)) throw new SettingsError("機能が見つかりません");
    if (key === "library" && enabled && !features.some((f) => f.libraryStorageReady?.()))
      throw new SettingsError("資料には保管場所の設定が要ります");
    if (key === "calendar" && enabled && appEnv().NIHO_FINANCE_ACCESS_TEAM)
      throw new SettingsError("Cloudflare Access を使う会社ではカレンダー連携を利用できません");
    if (key === "calendar" && enabled && !appEnv().NIHO_FINANCE_API_ORIGIN)
      throw new SettingsError("カレンダー連携には API のサービスの配備が要ります");
    await setCompanyFeature(getPrismaClient(), key, enabled, { actor: await actor() });
    revalidatePath("/", "layout");
    return null;
  });
}

const prisma = () => getPrismaClient();
const by = async () => ({ actor: await actor() });
/** Step 1: registers the company, or updates it when the owner came back to this step. */
export async function saveCompanyStepAction(
  _previous: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  const result = await attempt(async () => {
    const values = formInput<CompanyInput>(formData);
    const existing = await getCompany(prisma());
    return runInTransaction(prisma(), async (tx) => {
      const options = await by();
      const company = existing
        ? await updateCompany(tx, values, options)
        : await createCompany(tx, values, options);
      if (formData.get("books") === "external")
        await setCompanyFeature(tx, "books", false, options);
      return company;
    });
  });
  if (!result.ok) return result;
  revalidatePath("/", "layout");
  redirect(features.some((feature) => feature.setup) ? stepHref("fiscal_year") : "/");
}

export async function saveCompanyAction(
  _previous: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  const result = await attempt(async () => {
    const stored = await getCompany(prisma());
    keepUntouched(formData, {
      ...toCompanyFormValues(stored),
      buildingName: stored?.invoiceBuildingName ?? "",
    });
    return updateCompany(
      prisma(),
      formInput(formData),
      await by(),
      formData.has("buildingName") ? { buildingName: formData.get("buildingName") } : undefined,
    );
  });
  if (!result.ok) return result;
  revalidatePath("/", "layout");
  return { ok: true, data: null };
}
