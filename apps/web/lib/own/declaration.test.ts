import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import {
  initializeOwn,
  release,
  ownInvalid,
  declaration,
  enableOwn,
  refreshApproval,
} from "./declaration";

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
  viewSha256: "0".repeat(64),
  sourceSha256: "0".repeat(64),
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
it("DB が立ち上がる前は起動を止め、開発中は承認を求めない", async () => {
  vi.stubEnv("NIHO_FINANCE_OWN_DIR", dir);
  vi.stubEnv("NIHO_FINANCE_OWN_SOCKET", "test");
  writeFileSync(file, JSON.stringify({ ...base, pages: [{ path: "/visits", title: "訪問" }] }));
  previous.mockRejectedValueOnce(new Error("connection"));
  await expect(initializeOwn()).rejects.toThrow("connection");
  previous.mockResolvedValue(null);
  vi.stubEnv("NODE_ENV", "development");
  await initializeOwn();
  await refreshApproval();
  expect(declaration.pages).toHaveLength(1);
});
it("起動時に検査した版を保持する", async () => {
  vi.stubEnv("NIHO_FINANCE_OWN_DIR", dir);
  vi.stubEnv("NIHO_FINANCE_OWN_SOCKET", "test");
  previous.mockResolvedValueOnce(null).mockResolvedValue({ approvedAt: new Date() });
  writeFileSync(file, JSON.stringify(base));
  await initializeOwn();
  writeFileSync(file, "bad");
  expect(release()?.manifest.version).toBe("1");
});

it("承認まで画面・カード・追加項目・変化を隠し、宣言が読めない時は配信を止める", async () => {
  vi.stubEnv("NIHO_FINANCE_OWN_DIR", dir);
  vi.stubEnv("NIHO_FINANCE_OWN_SOCKET", "test");
  vi.stubEnv("NODE_ENV", "production");
  previous.mockResolvedValueOnce(null).mockResolvedValue({ approvedAt: null });
  writeFileSync(
    file,
    JSON.stringify({
      ...base,
      pages: [{ path: "/visits", title: "訪問" }],
      cards: [{ on: "partner", title: "訪問" }],
      items: { partner: [{ key: "area", type: "text", label: "地域" }] },
      changes: { "partner.updated": { allow: [] } },
    }),
  );
  await initializeOwn();
  expect(declaration.pages).toEqual([]);
  expect(declaration.cards).toEqual([]);
  expect(declaration.items).toEqual({});
  expect(declaration.changes).toEqual({});
  enableOwn("other");
  expect(declaration.pages).toEqual([]);
  enableOwn(release()!.hash);
  expect(declaration.pages).toHaveLength(1);
  rmSync(file);
  await refreshApproval();
  expect(ownInvalid()).toBe(true);
  expect(declaration.changes).toEqual({});
});
