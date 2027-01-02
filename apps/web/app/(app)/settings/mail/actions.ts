"use server";

import {
  changeMailSender,
  getPrismaClient,
  recordMailTest,
  saveMailCandidate,
  SettingsError,
  type MailPurpose,
} from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { attempt } from "@/lib/action-result";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";
import { appEnv } from "@/lib/env";
import { mailCheckText } from "@/lib/jobs/mail-check";
import { mailSource, sendMail } from "@/lib/mail";

const logOnly = "このサーバーは、メールを送らずに記録だけを残す設定です";

export async function testMailAction(form: FormData) {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  return attempt(async () => {
    const env = appEnv();
    if (env.NIHO_FINANCE_MAIL === "log") throw new SettingsError(logOnly);
    const db = getPrismaClient();
    const email = await actor();
    const candidate = await saveMailCandidate(db, form, email);
    const purpose = candidate.purpose as MailPurpose;
    const source = await mailSource(purpose, { db, env, test: candidate });
    const result = await sendMail(
      {
        purpose,
        to: [email],
        subject: "送信の確認",
        prefixSubject: false,
        text: mailCheckText({
          sentAt: new Date(),
          gitSha: env.NIHO_FINANCE_GIT_SHA,
          appUrl: env.NIHO_FINANCE_APP_URL,
        }),
      },
      env,
      source,
    );
    await recordMailTest(
      db,
      candidate.id,
      result.ok && result.transport === "smtp"
        ? "sent"
        : !result.ok && result.category && result.category !== "stopped"
          ? result.category
          : "other",
    );
    revalidatePath("/settings", "layout");
    return null;
  });
}

export async function changeMailAction(
  operation: "activate" | "cancel" | "delete",
  purpose: MailPurpose,
  id: string,
) {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  return attempt(async () => {
    if (appEnv().NIHO_FINANCE_MAIL === "log") throw new SettingsError(logOnly);
    if (!["activate", "cancel", "delete"].includes(operation))
      throw new SettingsError("設定が変わりました。画面を読み込み直してください");
    await changeMailSender(getPrismaClient(), operation, purpose, id, await actor());
    revalidatePath("/", "layout");
    return null;
  });
}
