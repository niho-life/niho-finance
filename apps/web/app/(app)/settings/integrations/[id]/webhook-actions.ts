"use server";

import {
  getPrismaClient,
  removeWebhook,
  retryWebhook,
  rotateWebhook,
  saveWebhook,
  SettingsError,
  testWebhook,
} from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { attempt, parseId } from "@/lib/action-result";
import type { ActionResult } from "@/lib/action-types";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";
import { sendWebhook, webhookTarget } from "@/lib/jobs/webhook-transport";

type Command = { type: "save"; form: FormData } | { type: "rotate" | "remove" | "test" | "retry" };

export async function webhookAction(
  id: string,
  command: Command,
): Promise<ActionResult<{ key?: string; result?: string }>> {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  return attempt(async () => {
    const db = getPrismaClient();
    const integrationId = parseId(id);
    const owner = await actor();
    const data: { key?: string; result?: string } = {};
    switch (command.type) {
      case "save": {
        const value = command.form.get("url");
        const target =
          typeof value === "string" &&
          value.length <= 2048 &&
          (await webhookTarget(value.trim()).catch(() => null));
        if (!target) throw new SettingsError("送信先のURLを確認してください", { field: "url" });
        const input = {
          url: target.url.href,
          names: command.form.getAll("names").map(String),
          enabled: command.form.get("enabled") === "on",
        };
        const key = await saveWebhook(db, integrationId, input, owner);
        if (key) data.key = key;
        break;
      }
      case "rotate":
        data.key = await rotateWebhook(db, integrationId, owner);
        break;
      case "remove":
        await removeWebhook(db, integrationId, owner);
        break;
      case "test":
        data.result = await testWebhook(db, integrationId, owner, sendWebhook);
        break;
      case "retry":
        await retryWebhook(db, integrationId, owner);
    }
    revalidatePath(`/settings/integrations/${integrationId}`);
    return data;
  });
}
