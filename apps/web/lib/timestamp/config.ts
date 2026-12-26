import type { TimestampSettings } from "@niho-finance/db";
import type { CalendarDate } from "@niho-finance/ledger";
import { appEnv, type AppEnv } from "../env";

export interface TimestampConfig extends TimestampSettings {
  /** The timestamp service's address: requests go there, certificates come from there. */
  address: string;
}

/** `null`: タイムスタンプ is off (13-documents §4.3), and nothing about it happens. */
export function timestampConfig(env: AppEnv = appEnv()): TimestampConfig | null {
  const address = env.NIHO_FINANCE_TIMESTAMP_ADDRESS;
  const from = env.NIHO_FINANCE_TIMESTAMP_FROM;
  if (!address || !from) return null;
  return {
    address: address.toLowerCase(),
    from: from as CalendarDate,
    monthlyLimit: env.NIHO_FINANCE_TIMESTAMP_MONTHLY_LIMIT,
  };
}
