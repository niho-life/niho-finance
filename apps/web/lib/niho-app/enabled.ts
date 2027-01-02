import { appEnv } from "../env";

export function isNihoAppEnabled() {
  const env = appEnv();
  return Boolean(env.NIHO_FINANCE_NIHO_APP_API_ORIGIN && env.NIHO_FINANCE_NIHO_APP_AUDIENCE);
}
