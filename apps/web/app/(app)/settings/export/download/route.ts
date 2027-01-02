import { features } from "@/features";
import { authorizeRoute, type MinimumRole } from "@/lib/authz";
import { actor } from "@/lib/actor";
import { backupDenial } from "@/lib/backup/access";
import {
  getPrismaClient,
  getSetupProgress,
  exportBackupSnapshot,
  recordExport,
} from "@niho-finance/db";
import { downloadResponse } from "@/lib/pdf/download";
import { redirect } from "next/navigation";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/**
 * freee・弥生・beancount are the exports of the books, open to 閲覧 too; the documents' archive and
 * the backup need 経理 (23-users-and-expenses §3.2). An unknown kind needs 経理 as well.
 */
function downloadMinimum(request: Request): MinimumRole {
  const kind = new URL(request.url).searchParams.get("kind");
  if (kind === "backup") return "payroll";
  return kind === "freee" || kind === "yayoi" || kind === "beancount" ? "viewer" : "accountant";
}

export async function GET(request: Request) {
  const denied = await authorizeRoute(downloadMinimum(request));
  if (denied) return denied;
  if (new URL(request.url).searchParams.get("kind") === "backup") {
    const denial = await backupDenial();
    if (denial)
      return new Response(denial, {
        status: 403,
        headers: { "cache-control": "no-store", "content-type": "text/plain; charset=utf-8" },
      });
  }
  const download = features.find((feature) => feature.exportDownload)?.exportDownload;
  if (download) return download(request);
  if (new URL(request.url).searchParams.get("kind") !== "backup")
    return new Response(null, { status: 404 });

  const db = getPrismaClient();
  if (!(await getSetupProgress(db)).ready) redirect("/setup");
  const audit = { actor: await actor() };
  const snapshot = await db.$transaction((tx) => exportBackupSnapshot(tx), {
    isolationLevel: "RepeatableRead",
    timeout: 600000,
  });
  await recordExport(db, { kind: "backup", format: "json" }, audit);
  return downloadResponse(JSON.stringify(snapshot), {
    fileName: "snapshot.json",
    contentType: "application/json",
  });
}
