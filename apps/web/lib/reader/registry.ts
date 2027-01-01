import { loadRootEnv } from "@niho-finance/db";
import { createNtaLookupFromEnv, ntaConfig, type NtaLookup } from "@niho-finance/importers";
export interface NtaStatus {
  /** 照合する is shown and readings look up the registration number. */
  enabled: boolean;
}

const globalForReader = globalThis as typeof globalThis & {
  __nihoFinanceNtaLookup?: NtaLookup;
};

export function ntaStatus(): NtaStatus {
  loadRootEnv();
  return { enabled: ntaConfig(process.env).status === "on" };
}

/**
 * The registry lookup, one per process so that its 24-hour cache of answers and its interval
 * between requests hold across requests; `null` without the application ID.
 */
export function getNtaLookup(): NtaLookup | null {
  const cached = globalForReader.__nihoFinanceNtaLookup;
  if (cached) return cached;
  loadRootEnv();
  const lookup = createNtaLookupFromEnv(process.env);
  if (lookup) globalForReader.__nihoFinanceNtaLookup = lookup;
  return lookup;
}
