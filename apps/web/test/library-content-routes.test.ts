// Requires features: library
import { beforeEach, expect, it, vi } from "vitest";
import type * as Storage from "@niho-finance/storage";
import type * as Db from "@niho-finance/db";
import { LibraryVersionMoved, LIBRARY_EDIT_MAX_BYTES } from "@niho-finance/db";
import { GET, POST } from "@/app/library/[id]/content/route";

const mocks = vi.hoisted(() => ({
  file: vi.fn(),
  save: vi.fn(),
  reserve: vi.fn(),
  discard: vi.fn(),
  authorize: vi.fn(),
  storage: { read: vi.fn(), write: vi.fn(), remove: vi.fn() },
}));
vi.mock("@niho-finance/db", async (original) => ({
  ...(await original<typeof Db>()),
  libraryFile: mocks.file,
  saveLibraryFileEdit: mocks.save,
  reserveLibraryUpload: mocks.reserve,
  discardLibraryUpload: mocks.discard,
}));
vi.mock("@niho-finance/storage", async (original) => ({
  ...(await original<typeof Storage>()),
  getLibraryStorage: () => mocks.storage,
}));
vi.mock("@/lib/authz", () => ({
  authorizeRoute: mocks.authorize,
  selfServiceIdentity: () => ({ id: "user", role: "employee" }),
}));
vi.mock("@/lib/data", () => ({ db: () => ({}), loadCompanyFeatures: () => ({ library: true }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const url = "https://example.invalid/library/item/content";
const ctx = { params: Promise.resolve({ id: "item" }) };
const file = { name: "資料.txt", storageKey: "file", versionId: "v1", byteSize: 3, canEdit: true };
const input = { versionId: "v1", edit: { kind: "text", text: "新" } };
function post(body: unknown = input, site = "same-origin") {
  return POST(
    new Request(url, {
      method: "POST",
      headers: { "content-type": "application/json", "sec-fetch-site": site },
      body: JSON.stringify(body),
    }),
    ctx,
  );
}
beforeEach(() => {
  vi.resetAllMocks();
  mocks.file.mockResolvedValue(file);
  mocks.storage.read.mockResolvedValue(new TextEncoder().encode("旧"));
  mocks.save.mockResolvedValue({ versionId: "v2" });
});
it("今の版と過去の版の権限を返し、キャッシュを止める", async () => {
  const res = await GET(new Request(url), ctx);
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(await res.json()).toEqual({
    versionId: "v1",
    canEdit: true,
    body: { kind: "text", text: "旧", encoding: "UTF-8" },
  });
  mocks.file.mockResolvedValue({ ...file, canEdit: false, versionId: "v0" });
  expect(await (await GET(new Request(url + "?version=v0"), ctx)).json()).toMatchObject({
    versionId: "v0",
    canEdit: false,
  });
  expect(mocks.file).toHaveBeenLastCalledWith({}, expect.anything(), "item", "v0");
  expect((await post()).status).toBe(404);
  expect(mocks.reserve).not.toHaveBeenCalled();
});
it("見えない資料と対象外を隠し、権限を確認する", async () => {
  for (const value of [null, { ...file, name: "資料.pdf" }]) {
    mocks.file.mockResolvedValue(value);
    expect((await GET(new Request(url), ctx)).status).toBe(404);
    expect((await post()).status).toBe(404);
  }
  mocks.authorize.mockReturnValue(new Response(null, { status: 403 }));
  expect((await GET(new Request(url), ctx)).status).toBe(403);
  expect((await post()).status).toBe(403);
  expect(mocks.storage.read).not.toHaveBeenCalled();
});
it("別の送信元、余分な項目、上限を超える JSON を拒む", async () => {
  for (const site of ["same-site", "cross-site"])
    expect((await post(input, site)).status).toBe(403);
  expect((await post({ ...input, extra: true })).status).toBe(400);
  expect(
    (await post({ ...input, edit: { kind: "text", text: "a".repeat(12 * 1024 * 1024) } })).status,
  ).toBe(413);
  expect(mocks.file).not.toHaveBeenCalled();
});
it("大きい資料と読めない資料は理由を返す", async () => {
  mocks.file.mockResolvedValueOnce({ ...file, byteSize: LIBRARY_EDIT_MAX_BYTES + 1 });
  expect((await GET(new Request(url), ctx)).status).toBe(422);
  expect(mocks.storage.read).not.toHaveBeenCalled();
  mocks.storage.read.mockResolvedValue(Uint8Array.of(255, 254));
  const response = await GET(new Request(url), ctx);
  expect(response.status).toBe(422);
  expect(await response.json()).toEqual({ error: "中身を正しく読めませんでした" });
  expect((await post()).status).toBe(422);
});
it("無変更は版を増やさず、変更時は予約して新しい版を返す", async () => {
  expect(await (await post({ ...input, edit: { kind: "text", text: "旧" } })).json()).toEqual({
    versionId: "v1",
  });
  expect(mocks.reserve).not.toHaveBeenCalled();
  expect(await (await post()).json()).toEqual({ versionId: "v2" });
  expect(mocks.reserve).toHaveBeenCalledWith({}, expect.anything(), expect.any(String), {
    itemId: "item",
    versionId: "v1",
  });
  expect(mocks.storage.write).toHaveBeenCalledWith(
    expect.any(String),
    new TextEncoder().encode("新"),
    "text/plain",
  );
  expect(mocks.save).toHaveBeenCalledWith(
    {},
    expect.anything(),
    "item",
    expect.objectContaining({ originalName: file.name, mime: "text/plain", byteSize: 3 }),
    "v1",
  );
});
it("競合を返し、書き込み後の競合なら予約を片づける", async () => {
  expect((await post({ ...input, versionId: "v0" })).status).toBe(409);
  expect(mocks.storage.read).not.toHaveBeenCalled();
  mocks.save.mockRejectedValue(new LibraryVersionMoved());
  const res = await post();
  expect(res.status).toBe(409);
  expect(await res.json()).toEqual({ error: "ほかの人が先に保存しました" });
  expect(mocks.discard).toHaveBeenCalledWith(
    {},
    expect.anything(),
    expect.any(String),
    expect.any(Function),
  );
});
it("全部消した内容は、理由を出して保存しない", async () => {
  const res = await post({ versionId: "v1", edit: { kind: "text", text: "" } });
  expect(res.status).toBe(422);
  expect(await res.json()).toEqual({ error: "空のファイルは保存できません" });
  expect(mocks.reserve).not.toHaveBeenCalled();
});
