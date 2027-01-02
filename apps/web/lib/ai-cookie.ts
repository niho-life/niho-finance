import { cookies } from "next/headers";
import { appEnv } from "./env";
import { SettingsError } from "@niho-finance/db";

const lifetime = 30 * 60;
function options() {
  const secure = !appEnv().NIHO_FINANCE_APP_URL?.startsWith("http://");
  return {
    name: secure ? "__Host-niho-ai" : "niho-ai",
    secure,
    httpOnly: true,
    sameSite: "lax" as const,
    path: "/",
  };
}
export async function startAiCookie(client: string) {
  (await cookies()).set({ ...options(), value: client + ":" + Date.now(), maxAge: lifetime });
}
export async function checkAiCookie(client: string, consume = false) {
  const jar = await cookies();
  const config = options();
  const [name, time] = jar.get(config.name)?.value.split(":") ?? [];
  if (consume) jar.set({ ...config, value: "", maxAge: 0 });
  const age = Date.now() - Number(time);
  if (name !== client || !(age >= 0 && age < lifetime * 1000))
    throw new SettingsError("登録情報から「接続」を押してください");
}
