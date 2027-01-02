// @vitest-environment jsdom
// Requires features: library
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DownloadSheet } from "../app/library/download-sheet";

const { loadDownloadAction } = vi.hoisted(() => ({ loadDownloadAction: vi.fn() }));
vi.mock("../app/library/actions", () => ({ loadDownloadAction }));

let host: HTMLDivElement;
let root: Root;
const close = vi.fn();
const fetched = vi.fn<typeof fetch>();
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", fetched);
  URL.createObjectURL = vi.fn(() => "blob:x");
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  vi.resetAllMocks();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const render = (...items: { id: string; kind: "doc" | "sheet" | "folder"; name: string }[]) =>
  act(async () => {
    root.render(<DownloadSheet items={items} versionId={undefined} onClose={close} />);
    await Promise.resolve();
  });
const press = (label: string) =>
  act(async () => {
    [...document.querySelectorAll("button")].find((b) => b.textContent === label)!.click();
    await new Promise((done) => setTimeout(done));
  });

it("文書は形を選ぶと、その名前で保存し、作れない理由はその場に出す", async () => {
  const saved: string[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    saved.push(this.download);
  });
  await render({ id: "a", kind: "doc", name: "架空の手引き" });
  expect(loadDownloadAction).not.toHaveBeenCalled();

  fetched.mockResolvedValueOnce(Response.json({ error: "長い文書です" }, { status: 400 }));
  await press("PDF");
  expect(fetched).toHaveBeenLastCalledWith("/library/a/download?format=pdf");
  expect(document.querySelector("[role=alert]")?.textContent).toBe("長い文書です");
  expect(close).not.toHaveBeenCalled();

  const name = "架空の手引き.docx";
  fetched.mockResolvedValueOnce(
    new Response("x", {
      headers: {
        "content-disposition": `attachment; filename="x"; filename*=UTF-8''${encodeURIComponent(name)}`,
      },
    }),
  );
  await press("Word");
  expect(saved).toEqual([name]);
  expect(close).toHaveBeenCalledTimes(1);
});

it("フォルダは件数と大きさを出し、大きすぎる時は中のフォルダから選ばせる", async () => {
  const folder = (id: string, count: number) => ({ id, name: id, count, bytes: 2048 });
  const data = { name: "規程", count: 12, bytes: 3 * 1024 ** 2, tooLarge: false, folders: [] };
  loadDownloadAction.mockResolvedValueOnce({ ok: true, data });
  await render({ id: "f", kind: "folder", name: "規程" });
  expect(document.body.textContent).toContain("資料 12 件 · 3.0 MB");
  const link = () => [...document.querySelectorAll("a")].map((a) => a.getAttribute("href"));
  expect(link()).toEqual(["/library/download?id=f"]);

  const folders = [folder("小", 5), folder("大", 2001)];
  loadDownloadAction.mockResolvedValueOnce({
    ok: true,
    data: { ...data, count: 2006, tooLarge: true, folders },
  });
  await render({ id: "f", kind: "folder", name: "規程" }, { id: "g", kind: "folder", name: "他" });
  expect(loadDownloadAction).toHaveBeenLastCalledWith({ ids: ["f", "g"] });
  expect(link()).toEqual([`/library/download?${new URLSearchParams({ id: "小" })}`]);
});
