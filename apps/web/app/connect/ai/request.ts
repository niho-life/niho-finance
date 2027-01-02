import { aiRequest, getPrismaClient, type AiQuery, SettingsError } from "@niho-finance/db";
import { selfServiceIdentity } from "@/lib/authz";
import { checkAiCookie } from "@/lib/ai-cookie";

export async function readAiRequest(query: AiQuery) {
  const user = await selfServiceIdentity("ai");
  const result = await aiRequest(getPrismaClient(), user, query);
  if ("error" in result) return result;
  try {
    await checkAiCookie(result.client.name);
  } catch (error) {
    if (error instanceof SettingsError) return { error: error.message };
    throw error;
  }
  return { ...result, bound: { query, areas: result.areas, userId: user.id } };
}
