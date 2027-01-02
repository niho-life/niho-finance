import type * as Fs from "node:fs/promises";
import type * as Db from "@niho-finance/db";
import { createHash } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { GET } from "../app/own-view/[hash]/route";
const html = `<script nonce="OWN_NONCE">const value = '<script nonce="OWN_NONCE">'</script>`;
const hash = "a".repeat(64);
const manifest = {
  pages: [{ path: "/test", access: "owner" }],
  cards: [],
  viewSha256: createHash("sha256").update(html).digest("hex"),
};
const user = vi.hoisted(() => ({ state: "registered", role: "owner", id: "a" }));
const approved = vi.hoisted(() => vi.fn());
vi.mock("node:fs/promises", async (original) => ({
  ...(await original<typeof Fs>()),
  readFile: () => Promise.resolve(Buffer.from(html)),
}));
vi.mock("../lib/authz", () => ({ currentUser: () => user, authorizeRoute: () => null }));
vi.mock("../lib/own/declaration", () => ({
  release: () => ({ manifest, hash }),
  ownApproval: approved,
}));
vi.mock("@niho-finance/db", async (original) => ({
  ...(await original<typeof Db>()),
  getPrismaClient: () => ({}),
}));
const nonce = "a".repeat(22) + "==";
function view(id = hash) {
  return GET(
    new Request("https://example.test/own-view/" + id, { headers: { "x-own-nonce": nonce } }),
    { params: Promise.resolve({ hash: id }) },
  );
}
afterEach(() => {
  user.role = "owner";
  user.state = "registered";
  approved.mockReset();
});
it("決めた位置の nonce だけを入れる", async () => {
  approved.mockResolvedValue(true);
  const result = await view();
  expect(result.status).toBe(200);
  expect(await result.text()).toBe(html.replace("OWN_NONCE", nonce));
});
it("別の版、承認前、権限のない人、未登録を断る", async () => {
  approved.mockResolvedValue(true);
  expect((await view("b".repeat(64))).status).toBe(404);
  for (const state of [null, false]) {
    approved.mockResolvedValue(state);
    expect((await view()).status).toBe(404);
  }
  approved.mockResolvedValue(true);
  user.role = "viewer";
  expect((await view()).status).toBe(404);
  user.role = "owner";
  user.state = "first_owner";
  expect((await view()).status).toBe(404);
});
