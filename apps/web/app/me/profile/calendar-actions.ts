"use server";

import {
  getPrismaClient,
  issueCalendarFeed,
  updateCalendarFeed,
  revokeCalendarFeed,
  SettingsError,
} from "@niho-finance/db";
import { CALENDAR_SOURCES } from "@niho-finance/db/calendar-rules";
import { revalidatePath } from "next/cache";
import { attempt } from "@/lib/action-result";
import { authorizeAction, selfServiceIdentity } from "@/lib/authz";
import { appEnv } from "@/lib/env";

function input(form: FormData) {
  const values = form.getAll("sources");
  const sources = CALENDAR_SOURCES.filter((source) => values.includes(source));
  if (sources.length !== values.length) throw new SettingsError("載せる物を選び直してください");
  return { sources, withNames: form.has("withNames") };
}

export async function issueCalendarFeedAction(form: FormData) {
  const denied = await authorizeAction("employee");
  if (denied) return denied;
  return attempt(async () => {
    const user = await selfServiceIdentity();
    const origin = appEnv().NIHO_FINANCE_API_ORIGIN;
    if (!origin) throw new SettingsError("カレンダー連携には API のサービスの配備が要ります");
    const { token } = await issueCalendarFeed(getPrismaClient(), user, input(form));
    revalidatePath("/me/profile");
    return { url: new URL(`/calendar/${token}.ics`, origin).href };
  });
}

export async function updateCalendarFeedAction(form: FormData) {
  const denied = await authorizeAction("employee");
  if (denied) return denied;
  return attempt(async () => {
    await updateCalendarFeed(getPrismaClient(), await selfServiceIdentity(), input(form));
    revalidatePath("/me/profile");
  });
}

export async function revokeCalendarFeedAction() {
  const denied = await authorizeAction("employee");
  if (denied) return denied;
  return attempt(async () => {
    await revokeCalendarFeed(getPrismaClient(), await selfServiceIdentity());
    revalidatePath("/me/profile");
  });
}
