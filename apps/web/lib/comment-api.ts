import { currentUser } from "@/lib/authz";
import { db } from "@/lib/data";
import { attempt } from "@/lib/action-result";
import { SettingsError, type PrismaClient } from "@niho-finance/db";

export async function writeBookComment(
  request: Request,
  write: (prisma: PrismaClient, userId: string, values: unknown) => Promise<unknown>,
): Promise<Response> {
  if (
    request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json"
  ) {
    return Response.json({ error: "コメントの入力形式が正しくありません" }, { status: 415 });
  }
  const result = await attempt(async () => {
    const prisma = await db();
    const user = await currentUser();
    const userId =
      user.state === "registered" && user.id
        ? user.id
        : (await prisma.user.findUnique({ where: { email: user.email }, select: { id: true } }))
            ?.id;
    if (!userId) throw new SettingsError("利用者を確認できません");
    const values: unknown = await request.json().catch(() => {
      throw new SettingsError("コメントの入力が正しくありません");
    });
    return write(prisma, userId, values);
  });
  return result.ok ? Response.json({ ok: true }) : Response.json(result, { status: 400 });
}
