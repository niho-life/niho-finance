// @vitest-environment jsdom
// Requires features: library customers
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CustomerLibrarySection, type CustomerLibraryRow } from "../app/library/customer-section";

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(),
  push: vi.fn(),
  toast: vi.fn(),
  upload: vi.fn(),
  openFolderAction: vi.fn(),
  loadCustomerLibraryAction: vi.fn(),
  loadChoicesAction: vi.fn(),
  linkAction: vi.fn(),
  unlinkAction: vi.fn(),
  createDocAction: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: mocks.refresh, push: mocks.push }),
}));
vi.mock("@/components/ui/toast", () => ({ useToast: () => mocks.toast }));
vi.mock("@/lib/library/upload-client", () => ({ uploadLibraryFile: mocks.upload }));
vi.mock("../app/library/actions", () => mocks);

const target = { dealId: "deal" };
const rows = Array.from({ length: 7 }, (_, index): CustomerLibraryRow => ({
  id: `item-${index}`,
  kind: "file",
  name: `架空資料${index}.pdf`,
  mime: "application/pdf",
  url: null,
  restricted: null,
  detail: "架空案件",
  linkId: index === 0 ? "link" : null,
}));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  vi.resetAllMocks();
  mocks.openFolderAction.mockResolvedValue({ ok: true, data: { id: "folder" } });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function render(list: readonly CustomerLibraryRow[], folderId: string | null = null) {
  act(() =>
    root.render(
      <CustomerLibrarySection
        target={target}
        folderId={folderId}
        canAdd
        rows={list}
        total={list.length}
        nextOffset={null}
      />,
    ),
  );
}
const settle = (run: () => void) =>
  act(async () => {
    run();
    await Promise.resolve();
  });
const button = (label: string) =>
  [...host.querySelectorAll("button")].find(
    (item) => item.textContent === label || item.getAttribute("aria-label") === label,
  )!;

it("5 件まで並べ、残りは「すべて見る」で開く", () => {
  render(rows, "folder");
  const names = () => [...host.querySelectorAll("a[href^='/library/item']")].length;
  expect(names()).toBe(5);
  expect(host.querySelector("h2 a")?.getAttribute("href")).toBe("/library/folder");
  act(() => button("すべて見る（7 件）").click());
  expect(names()).toBe(7);
});

it("100 件を超えるときは続きも取得する", async () => {
  mocks.loadCustomerLibraryAction.mockResolvedValue({
    ok: true,
    data: { rows: [rows[6]], nextOffset: null },
  });
  await settle(() =>
    root.render(
      <CustomerLibrarySection
        target={target}
        folderId={null}
        canAdd
        rows={rows.slice(0, 6)}
        total={101}
        nextOffset={100}
      />,
    ),
  );
  await settle(() => button("すべて見る（101 件）").click());
  expect(mocks.loadCustomerLibraryAction).toHaveBeenCalledWith({ target, offset: 100 });
  expect(host.textContent).toContain("架空資料6.pdf");
});

it("ファイルを置くときにだけフォルダを作り、その中へ送る", async () => {
  mocks.upload.mockResolvedValue({ outcome: "saved", id: "new" });
  render([]);
  expect(mocks.openFolderAction).not.toHaveBeenCalled();
  const input = host.querySelector<HTMLInputElement>("input[aria-label=置くファイル]")!;
  const file = new File(["a"], "架空.pdf");
  Object.defineProperty(input, "files", { value: [file] });
  await settle(() => input.dispatchEvent(new Event("change", { bubbles: true })));
  expect(mocks.openFolderAction).toHaveBeenCalledWith(target);
  expect(mocks.upload).toHaveBeenCalledWith(file, { parentId: "folder" }, expect.any(Function));
  expect(mocks.refresh).toHaveBeenCalledOnce();
});

it("フォルダを開けなければ送らず、理由を出す", async () => {
  mocks.openFolderAction.mockResolvedValue({ ok: false, error: "資料が見つかりません" });
  render([]);
  const input = host.querySelector<HTMLInputElement>("input[aria-label=置くファイル]")!;
  Object.defineProperty(input, "files", { value: [new File(["a"], "架空.pdf")] });
  await settle(() => input.dispatchEvent(new Event("change", { bubbles: true })));
  expect(mocks.upload).not.toHaveBeenCalled();
  expect(host.textContent).toContain("資料が見つかりません");
});

it("ほかの場所の資料を選んで付け、付けた物だけを外せる", async () => {
  mocks.loadChoicesAction.mockResolvedValue({
    ok: true,
    data: [
      { id: "item-0", kind: "file", name: "架空資料0.pdf", mime: null, place: "" },
      { id: "other", kind: "doc", name: "架空の手順", mime: null, place: "総務" },
    ],
  });
  mocks.linkAction.mockResolvedValue({ ok: true, data: null });
  mocks.unlinkAction.mockResolvedValue({ ok: true, data: null });
  render(rows.slice(0, 2));
  act(() => button("追加").click());
  await settle(() => button("資料を選ぶ").click());
  await vi.waitFor(
    async () => {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(host.querySelectorAll("ul[aria-label=資料] button")).toHaveLength(2);
    },
    { timeout: 5000 },
  );
  const choices = [...host.querySelectorAll<HTMLButtonElement>("ul[aria-label=資料] button")];
  expect(choices.map((item) => item.disabled)).toEqual([true, false]);
  await settle(() => choices[1]!.click());
  expect(mocks.linkAction).toHaveBeenCalledWith({ itemId: "other", target });
  expect(button("架空資料1.pdfを外す")).toBeUndefined();
  await settle(() => button("架空資料0.pdfを外す").click());
  expect(mocks.unlinkAction).toHaveBeenCalledWith({ linkId: "link" });
});
