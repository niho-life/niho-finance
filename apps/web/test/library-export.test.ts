import { expect, it, vi } from "vitest";
import { unzipSync } from "fflate";
import { libraryExportName } from "@niho-finance/db";
import { createPdf } from "../lib/library/pdf";
import { libraryZip, zipLimit } from "../lib/library/zip";
import { exportLibrary } from "../lib/library/export";

it("名前を安全にし、拡張子を残したまま重複を解消する", () => {
  const used = new Set(["_con.txt"]);
  expect(libraryExportName("CON.txt. ")).toBe("_CON.txt");
  expect(libraryExportName("con.TXT", used)).toBe("_con（2）.TXT");
  expect(libraryExportName("../a:b*?\\")).toBe(".._a_b___");
  expect(libraryExportName("..")).toBe("_");
  const long = libraryExportName("紙".repeat(200) + ".pdf");
  expect(Buffer.byteLength(long)).toBeLessThanOrEqual(255);
  expect(long.endsWith(".pdf")).toBe(true);
});

it("読めなかった物だけを記録し、後のファイルを続けて送る", async () => {
  const entries = ["前.txt", "失敗.txt", "後.txt"].map((path) => ({ path }));
  const stream = libraryZip(
    entries,
    ({ path }) => {
      if (path === "失敗.txt") throw new Error();
      return Promise.resolve(Buffer.from(path));
    },
    new AbortController().signal,
  );
  const files = unzipSync(new Uint8Array(await new Response(stream).arrayBuffer()));
  expect(Object.keys(files)).toEqual(["前.txt", "後.txt", "読み込めなかった物.txt"]);
  expect(Buffer.from(files["読み込めなかった物.txt"]!).toString()).toBe("失敗.txt");
  expect(zipLimit(2000, 1024 ** 3)).toBeNull();
  expect(zipLimit(2001, 0)).toBeTruthy();
  expect(zipLimit(1, 1024 ** 3 + 1)).toBeTruthy();
});

it("切断後に次の資料を読まない", async () => {
  const abort = new AbortController();
  const load = vi.fn(() => {
    abort.abort();
    return Promise.resolve(new Uint8Array());
  });
  const reader = libraryZip([{ path: "a" }, { path: "b" }], load, abort.signal).getReader();
  expect((await reader.read()).done).toBe(true);
  expect(load).toHaveBeenCalledTimes(1);
});

it("画像のある Markdown は ZIP にまとめ、CSV は式を逃がす", async () => {
  const base = { name: "例", id: "x" };
  const storage = { read: () => Promise.resolve(new Uint8Array([1, 2])) };
  const link = {
    type: "paragraph",
    content: [
      {
        type: "text",
        text: "中",
        marks: [{ type: "link" as const, attrs: { href: "/library/a" } }],
      },
    ],
  };
  vi.stubEnv("NIHO_FINANCE_APP_URL", "https://office.example.com");
  const md = await exportLibrary(
    {
      ...base,
      kind: "doc",
      body: { type: "doc", content: [{ type: "image", attrs: { id: "img" } }, link] },
      images: [{ id: "img", mime: "image/png", storageKey: "x", byteSize: 2 }],
    },
    "md",
    storage,
  );
  const files = unzipSync(md!.bytes);
  expect(Object.keys(files)).toEqual(["images/img.png", "例.md"]);
  expect(Buffer.from(files["例.md"]!).toString()).toContain(
    "[中](<https://office.example.com/library/a>)",
  );
  vi.stubEnv("NIHO_FINANCE_APP_URL", "");
  const plain = await exportLibrary(
    { ...base, kind: "doc", body: { type: "doc", content: [link] }, images: [] },
    "md",
    storage,
  );
  expect(Buffer.from(plain!.bytes).toString()).toBe("中\n");
  const csv = await exportLibrary(
    {
      ...base,
      kind: "sheet",
      body: {
        columns: [{ name: "列", id: "a", type: "text", width: 100 }],
        rows: [{ id: "b", cells: { a: "=1+1" } }],
      },
    },
    "csv",
    storage,
  );
  expect(Buffer.from(csv!.bytes).toString()).toBe('\ufeff列\r\n"\'=1+1"\r\n');
});

it("日本語の文書と横長の表を PDF にする", async () => {
  const doc = await createPdf({
    title: "架空の文書",
    images: new Map(),
    doc: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "本文", marks: [{ type: "italic" }] }],
        },
      ],
    },
  });
  const sheet = await createPdf({
    title: "架空の表",
    sheet: {
      columns: Array.from({ length: 8 }, (_, i) => ({
        name: "列",
        id: String(i),
        type: "text",
        width: 100,
      })),
      rows: [],
    },
  });
  expect(Buffer.from(doc).toString("latin1")).toMatch(/\/MediaBox \[0 0 595.* 841/);
  expect(Buffer.from(sheet).toString("latin1")).toMatch(/\/MediaBox \[0 0 841.* 595/);
});

it("表の行は途中で切らず、見出しを全部のページに出し、大きすぎる物は断る", async () => {
  const sheet = (rows: number, text = "例") => ({
    columns: [{ name: "列", id: "a", type: "text" as const, width: 100 }],
    rows: Array.from({ length: rows }, (_, i) => ({ id: String(i), cells: { a: text } })),
  });
  const pages = (bytes: Uint8Array) =>
    Buffer.from(bytes)
      .toString("latin1")
      .match(/\/Type \/Page\b/g)?.length;
  expect(pages(await createPdf({ title: "表", sheet: sheet(60) }))).toBe(2);
  // One cell longer than a page goes on over the next ones.
  expect(pages(await createPdf({ title: "表", sheet: sheet(1, "長い文。".repeat(2000)) }))).toBe(3);
  expect(() => createPdf({ title: "表", sheet: sheet(10_001) })).toThrow("Excel か CSV");
  const content = Array.from({ length: 1_501 }, () => ({ type: "paragraph", content: [] }));
  expect(() =>
    createPdf({ title: "文書", doc: { type: "doc", content }, images: new Map() }),
  ).toThrow("Word");
});
