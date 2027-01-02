"use server";
import {
  approveAiRequest,
  checkAiQuery,
  getPrismaClient,
  SettingsError,
  type AiQuery,
} from "@niho-finance/db";
import { authorizeAction, selfServiceIdentity } from "@/lib/authz";
import { attempt } from "@/lib/action-result";
import { checkAiCookie } from "@/lib/ai-cookie";

type Bound = { query: AiQuery; areas: string[]; userId: string };
async function verify(bound: Bound) {
  const user = await selfServiceIdentity("ai");
  const checked = checkAiQuery(bound.query);
  await checkAiCookie(checked.client?.name ?? "", true);
  if (!checked.client || user.id !== bound.userId)
    throw new SettingsError("要求を確かめてください");
  return { user, reply: checked.reply };
}

export async function approveAiRequestAction(bound: Bound, form: FormData) {
  const denied = await authorizeAction("ai");
  if (denied) return denied;
  return attempt(async () => {
    const { user, reply } = await verify(bound);
    const areas = form.getAll("areas");
    if (!areas.every((a): a is string => typeof a === "string" && bound.areas.includes(a)))
      return { url: reply("error", "access_denied") };
    try {
      return await approveAiRequest(getPrismaClient(), user, bound.query, areas);
    } catch {
      throw new SettingsError("許可できませんでした");
    }
  });
}

export async function denyAiRequestAction(bound: Bound) {
  const denied = await authorizeAction("ai");
  if (denied) return denied;
  return attempt(async () => {
    const { reply } = await verify(bound);
    return { url: reply("error", "access_denied") };
  });
}
