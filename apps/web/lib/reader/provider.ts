import { loadRootEnv } from "@niho-finance/db";
import { createReader, type ReaderProvider } from "@niho-finance/reader";
const globalForReader = globalThis as typeof globalThis & { __nihoFinanceReader?: ReaderProvider };
/**
 * The provider, one per process (like the document storage); `null` when reading is off or
 * misconfigured. A recorded provider whose file cannot be read throws its `ReaderError`.
 */
export function getReader(): ReaderProvider | null {
  const cached = globalForReader.__nihoFinanceReader;
  if (cached) return cached;
  loadRootEnv();
  const reader = createReader(process.env);
  if (reader) globalForReader.__nihoFinanceReader = reader;
  return reader;
}
