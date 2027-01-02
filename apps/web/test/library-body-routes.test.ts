// Requires features: library
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as Db from "@niho-finance/db";
import { POST } from "@/app/library/[id]/end/route";
import { prepareSchema, completeSchema, checkFormat } from "@/app/library/files/request";

const end = vi.hoisted(() => vi.fn());
vi.mock("@niho-finance/db", async (original) => ({
  ...(await original<typeof Db>()),
  endLibraryEdit: end,
}));
vi.mock("@/lib/authz", () => ({
  authorizeRoute: () => null,
  selfServiceIdentity: () => ({ id: "viewer", role: "employee" }),
}));
vi.mock("@/lib/data", () => ({ db: () => ({}) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const origin = "https://example.invalid";
const input = { key: "tab" };
function beacon(headers: HeadersInit, body = JSON.stringify(input)) {
  return POST(
    new Request(origin + "/library/item/end", {
      method: "POST",
      headers,
      body: new Blob([body]),
    }),
    { params: Promise.resolve({ id: "item" }) },
  );
}

describe("編集終了のビーコン", () => {
  beforeEach(() => {
    end.mockClear();
  });
  it("同じ送信元のBlobから鍵を読み取り、204を返す", async () => {
    const response = await beacon({ origin, "sec-fetch-site": "same-origin" });
    expect(response.status).toBe(204);
    expect(end).toHaveBeenCalledWith({}, { id: "viewer", role: "employee" }, "item", input);
  });
  it("別のサイト、同じサイトの別ホストを拒む", async () => {
    for (const site of ["cross-site", "same-site"])
      expect((await beacon({ "sec-fetch-site": site })).status).toBe(403);
    expect(end).not.toHaveBeenCalled();
  });
  it("コンテナの中のホスト名が画面のホスト名と違っても受ける", async () => {
    const response = await beacon({
      origin: "https://office.example.invalid",
      "sec-fetch-site": "same-origin",
    });
    expect(response.status).toBe(204);
  });
  it("不正なJSONや鍵を拒む", async () => {
    for (const body of ["{", "{}", "x".repeat(4097)])
      expect((await beacon({ origin }, body)).status).toBe(400);
    expect(end).not.toHaveBeenCalled();
  });
});

describe("文書の画像", () => {
  const image = {
    imageFor: "item",
    originalName: "photo.png",
    mime: "image/png",
    byteSize: 10 * 1024 * 1024,
    sha256: "a".repeat(64),
  };
  it("10 MBまでの画像を受け、他の宛先との混在や対象外の形式を拒む", () => {
    expect(prepareSchema.parse(image)).toEqual(image);
    expect(checkFormat({ ...image, originalName: "image" })).toBe("image.png");
    for (const invalid of [
      { byteSize: image.byteSize + 1 },
      { mime: "image/heic" },
      { parentId: null },
    ]) {
      expect(prepareSchema.safeParse({ ...image, ...invalid }).success).toBe(false);
      expect(
        completeSchema.safeParse({
          ...image,
          ...invalid,
          key: "library/2027/01/01ARZ3NDEKTSV4RRFFQ69G5FAV",
        }).success,
      ).toBe(false);
    }
    expect(() => checkFormat({ ...image, originalName: "other.pdf" })).toThrow("形式");
  });
});
