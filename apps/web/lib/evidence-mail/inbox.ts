import { z } from "zod";
import { recordDeliveryReport, importMailedStatement, settleAfterImport } from "@niho-finance/db";
import { EVIDENCE_MAIL_MIME } from "@niho-finance/reader";
import { DOCUMENT_MAX_BYTES } from "@niho-finance/ledger";
import { appEnv } from "@/lib/env";
import { JOB_ACTOR, type JobContext } from "@/lib/jobs/run";
import { logEvent } from "@/lib/log";
import { getDocumentStorage } from "@niho-finance/storage";
import { sha256Hex } from "@niho-finance/storage/save";
import { timestampConfig } from "@/lib/timestamp/config";
import { takeTimestampMail } from "@/lib/timestamp/receive";
import { scheduleAutomaticReading } from "@/lib/reader/automatic";

import { importEvidenceEmail } from "./import";

const deliveryReport = z.object({
  deliveryId: z.string().max(100).nullable(),
  messageId: z.string().max(998).nullable(),
  recipients: z.array(
    z.object({
      address: z.string().max(254),
      action: z.string(),
      status: z.string(),
    }),
  ),
});
const retryResult = z.object({ quarantined: z.boolean() });
const deliveryKeys = z.array(z.string().regex(/^[a-f0-9]{64}$/)).max(12);

export async function importEvidenceMailInbox({ prisma }: JobContext) {
  const { NIHO_FINANCE_EVIDENCE_MAIL_URL: url, NIHO_FINANCE_EVIDENCE_MAIL_TOKEN: token } = appEnv();
  if (!url || !token) return { received: 0, skipped: "unconfigured" };
  const origin = new URL(url).origin;
  async function request(path: string, method = "GET") {
    return fetch(origin + path, {
      method,
      headers: { authorization: `Bearer ${token}` },
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
  }
  /** A timestamp certificate is kept with its photo (13 §4.3); everything else is evidence. */
  async function importMessage(raw: Uint8Array, channel: "automatic" | "manual") {
    const timestamp = timestampConfig();
    if (
      timestamp &&
      (await takeTimestampMail(prisma, getDocumentStorage(), raw, channel, {
        config: timestamp,
        actor: JOB_ACTOR,
      }))
    ) {
      return;
    }
    const storage = getDocumentStorage();
    const imported = await importEvidenceEmail(prisma, storage, raw, channel, JOB_ACTOR);
    for (const { id, fileName } of imported.statements) {
      const { storageKey } = await prisma.document.findUniqueOrThrow({
        where: { id },
        select: { storageKey: true },
      });
      await importMailedStatement(
        prisma,
        { documentId: id, emailId: imported.id, fileName, bytes: await storage.read(storageKey) },
        { actor: JOB_ACTOR, afterImport: settleAfterImport },
      );
    }
    if (imported.readAsMessage) await scheduleAutomaticReading(imported.id, EVIDENCE_MAIL_MIME);
    else
      for (const file of imported.attachments) await scheduleAutomaticReading(file.id, file.mime);
  }
  const listing = await request("/pending");
  if (!listing.ok) throw new Error("証憑メールの受信箱を取得できません");
  const pending = deliveryKeys.parse(await listing.json());
  let received = 0;
  let failed = 0;
  for (const id of pending) {
    try {
      const path = `/pending/${id}`;
      const inbox = await request(path);
      if (inbox.status === 404) continue;
      if (!inbox.ok) throw new Error("could not read staging message");
      const channel = inbox.headers.get("x-evidence-mail-channel");
      if (channel !== "manual" && channel !== "automatic" && channel !== "delivery")
        throw new Error("unknown evidence mail channel");
      if (Number(inbox.headers.get("content-length") ?? 0) > DOCUMENT_MAX_BYTES)
        throw new Error("oversized staging message");
      const raw = new Uint8Array(await inbox.arrayBuffer());
      if (sha256Hex(raw) !== id) throw new Error("staging message hash mismatch");
      if (channel === "delivery") {
        const report = deliveryReport.safeParse(JSON.parse(new TextDecoder().decode(raw)));
        const matched = report.success
          ? await recordDeliveryReport(prisma, report.data, { actor: JOB_ACTOR })
          : 0;
        if (!matched) logEvent("INFO", "customer_mail.ignored", { count: 1 });
      } else {
        await importMessage(raw, channel);
      }
      if (!(await request(path, "DELETE")).ok)
        throw new Error("failed to acknowledge staged email");
      received++;
    } catch {
      // Bound retries without blocking later deliveries.
      const retry = await request(`/pending/${id}/retry`, "POST").catch(() => null);
      const retryState = retryResult.safeParse(await retry?.json().catch(() => null));
      const quarantined = retry?.ok === true && retryState.success && retryState.data.quarantined;
      logEvent("ERROR", "document.email_import_failed", { delivery: id, quarantined });
      failed++;
    }
  }
  if (failed) throw new Error(`メール ${failed} 件を取り込めませんでした`);
  return { received, failed };
}
