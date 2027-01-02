import { downloadJournalExport, getPrismaClient } from "@niho-finance/db";
import { CSV_CONTENT_TYPES } from "@niho-finance/reports";
import { actor } from "@/lib/actor";
import { attempt } from "@/lib/action-result";
import { authorizeRoute, payrollVisibility } from "@/lib/authz";
import { csvResponse, zipResponse } from "@/lib/pdf/download";

export async function GET(request: Request) {
  const denied = await authorizeRoute("accountant");
  if (denied) return denied;
  const id = new URL(request.url).searchParams.get("id");
  const result = await attempt(
    async () =>
      id &&
      downloadJournalExport(getPrismaClient(), id, {
        actor: await actor(),
        ...(await payrollVisibility()),
      }),
  );
  if (!result.ok) return new Response(result.error, { status: 403 });
  const file = result.data;
  if (!file) return new Response(null, { status: 404 });
  const { content, fileName } = file;
  return fileName.endsWith(".zip")
    ? zipResponse(content, fileName)
    : csvResponse(
        content,
        fileName,
        CSV_CONTENT_TYPES[fileName.startsWith("freee") ? "utf8" : "sjis"],
      );
}
