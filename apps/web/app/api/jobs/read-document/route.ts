import { z } from "zod";
import { runJob } from "@/lib/jobs/run";
import { automaticRead } from "@/lib/reader/automatic";
import { isServiceFailure } from "@/lib/reader/failure";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const requestSchema = z.object({ documentId: z.string().min(1).max(64) });

/** A failure the operator must fix fails the job, which alerts (20-reader §5.3). */
export async function POST(request: Request) {
  return runJob(request, "read-document", async () => {
    const { documentId } = requestSchema.parse(await request.json());
    const result = await automaticRead(documentId);
    if (result.reading === "error") throw new Error("自動読み取りを完了できませんでした");
    if (result.reading !== "failed") return { documentId, reading: result.reading };
    const { code, httpStatus } = result.failure;
    if (isServiceFailure(result.failure)) {
      throw new Error(
        `読み取りに失敗しました（${code}${httpStatus ? `・HTTP ${httpStatus}` : ""}）`,
      );
    }
    return { documentId, reading: "failed", code };
  });
}
