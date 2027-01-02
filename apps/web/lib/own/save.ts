"use server";
import { authorizeAction, currentUser } from "../authz";
import { getPrismaClient } from "@niho-finance/db";
import { ApiError } from "@niho-finance/api";
import { declaration } from "./declaration";
import { ownValues } from "./values";
import { customerTarget, type Target, type Stored } from "./items";
export async function saveItems(
  on: Target,
  id: string,
  patch: Record<string, string | boolean | null>,
) {
  const denied = await authorizeAction(customerTarget(on) ? "customers" : "accountant");
  if (denied) return denied;
  const user = await currentUser();
  if (user.state !== "registered") return { error: "利用者を確認してください" };
  try {
    const { values } = await ownValues(
      getPrismaClient(),
      declaration.items,
      user,
      AbortSignal.timeout(15000),
      on,
      id,
      patch,
    );
    return { values: values as Stored };
  } catch (e) {
    return { error: e instanceof ApiError ? e.message : "保存できませんでした" };
  }
}
