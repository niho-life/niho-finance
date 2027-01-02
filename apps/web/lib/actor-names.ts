import { integrationActorNames } from "@niho-finance/db";
import { db } from "@/lib/data";

export async function actorNames(actors: readonly string[]): Promise<Record<string, string>> {
  const emails = [...new Set(actors.filter((actor) => actor !== "system"))];
  const users = emails.length
    ? await (
        await db()
      ).user.findMany({
        where: { email: { in: emails } },
        select: { email: true, name: true },
      })
    : [];
  const names: Record<string, string> = {
    system: "自動",
    ...(await integrationActorNames(await db(), emails)),
  };
  for (const user of users) names[user.email] = user.name || "名前未登録";
  return names;
}
