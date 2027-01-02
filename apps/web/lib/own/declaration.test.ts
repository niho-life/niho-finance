import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import { initializeOwn, release, ownInvalid } from "./declaration";

const previous = vi.hoisted(() => vi.fn());
vi.mock("@niho-finance/db", async (original) => ({
  ...(await original<typeof Db>()),
  getPrismaClient: () => ({ ownRelease: { findFirst: previous } }),
}));
import type * as Db from "@niho-finance/db";
const dir = mkdtempSync(join(tmpdir(), "manifest-"));
const file = join(dir, "manifest.json");
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const base = {
  contract: 2,
  version: "1",
  serverSha256: "0".repeat(64),
  api: [],
  pages: [],
  cards: [],
  changes: {},
  items: {},
  tables: {},
};
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  Reflect.deleteProperty(globalThis, "ownState");
  rmSync(file, { force: true });
});
it("宣言がなければ DB を読まない", async () => {
  vi.stubEnv("NIHO_FINANCE_OWN_DIR", dir);
  previous.mockClear();
  await initializeOwn();
  expect(previous).not.toHaveBeenCalled();
  expect(release()).toBeUndefined();
  expect(ownInvalid()).toBe(false);
});
it("過去の給与と不正な宣言で専用の部分を止める", async () => {
  vi.stubEnv("NIHO_FINANCE_OWN_DIR", dir);
  vi.stubEnv("NIHO_FINANCE_OWN_SOCKET", "test");
  previous.mockResolvedValue({ hash: "previous" });
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  for (const value of [
    { ...base, api: [{ method: "GET", path: "/read", allow: ["own:read"] }] },
    { ...base, extra: true },
  ]) {
    writeFileSync(file, JSON.stringify(value));
    await initializeOwn();
    expect(ownInvalid()).toBe(true);
    expect(release()).toBeUndefined();
    Reflect.deleteProperty(globalThis, "ownState");
  }
  expect(log).toHaveBeenCalledTimes(2);
});
it("起動時に検査した版を保持する", async () => {
  vi.stubEnv("NIHO_FINANCE_OWN_DIR", dir);
  vi.stubEnv("NIHO_FINANCE_OWN_SOCKET", "test");
  previous.mockResolvedValue(null);
  writeFileSync(file, JSON.stringify(base));
  await initializeOwn();
  writeFileSync(file, "bad");
  expect(release()?.manifest.version).toBe("1");
});
