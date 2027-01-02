"use server";
import { authorizeAction, currentUser } from "../authz";
import { getPrismaClient } from "@niho-finance/db";
import { ApiError } from "@niho-finance/api";
import { saveOwnValues } from "./values";
import type { Target } from "./items";
export async function saveItems(
  hash: string,
  on: Target,
  id: string,
  patch: Record<string, string | boolean | null>,
) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  const user = await currentUser();
  if (user.state !== "registered") return { error: "利用者を確認してください" };
  try {
    return await saveOwnValues(getPrismaClient(), hash, user, on, id, patch);
  } catch (e) {
    return { error: e instanceof ApiError ? e.message : "保存できませんでした" };
  }
}
