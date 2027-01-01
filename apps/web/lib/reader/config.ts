import { getReader } from "./provider";
export { getReader } from "./provider";
export { getNtaLookup, ntaStatus, type NtaStatus } from "./registry";
import { loadRootEnv } from "@niho-finance/db";
import {
  createAnthropicReader,
  readerConfig,
  type ReaderModel,
  type ReaderProvider,
} from "@niho-finance/reader";

/**
 * The reading provider and the registry lookup of this process (20-reader §2.2・§8.2), chosen by
 * the environment. Screens get only whether each is on and with what model; the API key and the
 * application ID stay in the packages and are never returned or logged from here.
 */

export interface ReaderStatus {
  /** A provider reads documents (読み取る・まとめて読み取る are shown). */
  enabled: boolean;
  /** The configured model, while enabled. */
  model: ReaderModel | null;
  /** A wrong setting, shown in the detail's 読み取り (the variable's name, never its value). */
  invalidReason: string | null;
}

const globalForReader = globalThis as typeof globalThis & {
  __nihoFinanceAutoReader?: ReaderProvider;
};

export function readerStatus(): ReaderStatus {
  loadRootEnv();
  const config = readerConfig(process.env);
  if (config.status === "on") return { enabled: true, model: config.model, invalidReason: null };
  if (config.status === "invalid") {
    return { enabled: false, model: null, invalidReason: config.reason };
  }
  return { enabled: false, model: null, invalidReason: null };
}

export function getAutoReader(): ReaderProvider | null {
  loadRootEnv();
  const config = readerConfig(process.env);
  if (config.status !== "on") return null;
  if (config.provider === "recorded") return getReader();
  return (globalForReader.__nihoFinanceAutoReader ??= createAnthropicReader({
    model: "claude-haiku-5-5",
    automatic: true,
  }));
}
