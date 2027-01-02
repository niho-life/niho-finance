// Requires features: library
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as Db from "@niho-finance/db";
import { GET } from "@/app/library/[id]/confirmations/route";
import { POST } from "@/app/library/[id]/end/route";
import { prepareSchema, completeSchema, checkFormat } from "@/app/library/files/request";

const csv = vi.hoisted(() => vi.fn());
const end = vi.hoisted(() => vi.fn());
vi.mock("@niho-finance/db", async (original) => ({
  ...(await original<typeof Db>()),
  endLibraryEdit: end,
  libraryConfirmationCsvRows: csv,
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

describe("確認のCSV", () => {
  const download = () =>
    GET(new Request(origin + "/library/item/confirmations?request=req"), {
      params: Promise.resolve({ id: "item" }),
    });
  it("権限がない場合は404を返す", async () => {
    csv.mockResolvedValueOnce(null);
    expect((await download()).status).toBe(404);
  });
  it("BOMと式の無効化を含め、確認日時を日本時間で出す", async () => {
    csv.mockResolvedValueOnce({
      itemName: "規程",
      versionNo: 1,
      rows: [
        {
          name: "=1+1",
          status: "確認済み",
          versionNo: 2,
          confirmedAt: new Date("2027-01-20T05:05:00Z"),
        },
        { name: "架空", status: "未確認", versionNo: null, confirmedAt: null },
      ],
    });
    const response = await download();
    expect(csv).toHaveBeenCalledWith(
      {},
      { id: "viewer", role: "employee" },
      { itemId: "item", requestId: "req" },
    );
    expect(response.headers.get("content-disposition")).toContain("attachment");
    const bytes = new Uint8Array(await response.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([239, 187, 191]);
    expect(new TextDecoder().decode(bytes)).toBe(
      '名前,状態,版,確認した日時\r\n"\'=1+1",確認済み,2,2027/01/20 14:05\r\n架空,未確認,,\r\n',
    );
  });
});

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
