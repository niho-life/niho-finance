import { z } from "zod";
import { runJob } from "@/lib/jobs/run";
import { automaticRead } from "@/lib/reader/automatic";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const requestSchema = z.object({ documentId: z.string().min(1).max(64) });

export async function POST(request: Request) {
  return runJob(request, "read-document", async () => {
    const { documentId } = requestSchema.parse(await request.json());
    await automaticRead(documentId);
    return { documentId };
  });
}
