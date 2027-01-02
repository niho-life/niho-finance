import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { beforeAll, afterEach, expect, it, vi } from "vitest";
import { buildPage } from "../scripts/build";

// jsdom はルートの開発用依存。画面で使う DOM の型だけを指定する。
const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (
    html: string,
    options: { runScripts: "dangerously"; url: string; beforeParse: (window: Window) => void },
  ) => { window: Window };
};
let html: string;
let window: Window;
beforeAll(async () => {
  html = await buildPage();
});
afterEach(() => window?.close());

function open() {
  window = new JSDOM(html, {
    runScripts: "dangerously",
    url: "file:///install-check.html",
    beforeParse(w) {
      Object.defineProperty(w, "TextEncoder", { value: TextEncoder });
    },
  }).window;
  return window.document;
}

const raw = JSON.stringify({
  tool: "niho-install-check",
  schema: 1,
  os: "Linux",
  arch: "x86_64",
  docker: "ok",
  composeMajor: 2,
  memoryMiB: 3911,
  freeDiskMiB: 51200,
  clock: "synced",
  updates: "active",
  registry: "reachable",
  url: "ok",
  issuer: "ok",
});
function choose(name: string, value: string) {
  window.document
    .querySelector<HTMLInputElement>('input[name="' + name + '"][value="' + value + '"]')!
    .click();
}
function paste(text: string) {
  const report = window.document.querySelector<HTMLTextAreaElement>("#report")!;
  report.value = text;
  report.dispatchEvent(new window.document.defaultView!.Event("input", { bubbles: true }));
}
function click(id: string) {
  window.document.getElementById(id)!.click();
}

it("未回答から判定が変わり、入力の誤りとリセットを扱う", () => {
  const doc = open();
  expect(doc.querySelectorAll("fieldset")).toHaveLength(7);
  expect(doc.querySelectorAll('[role="status"]')).toHaveLength(1);
  expect(doc.getElementById("empty")!.hidden).toBe(false);
  expect(doc.getElementById("server")!.hidden).toBe(true);
  choose("place", "shared");
  expect(doc.getElementById("overall")!.textContent).toBe("この形では使えません");
  choose("place", "server");
  expect(doc.getElementById("server")!.hidden).toBe(false);
  paste("<img src=x>");
  expect(doc.getElementById("error")!.textContent).toBe(
    "結果を読み取れませんでした。check-server.sh の出力を、そのまま貼り付けてください。",
  );
  expect(doc.querySelector("img")).toBeNull();
  paste(raw);
  expect(doc.getElementById("error")!.textContent).toBe("");
  expect(doc.getElementById("details")!.textContent).toContain("Docker を使えます。");
  choose("url", "yes");
  choose("signIn", "google");
  choose("roster", "screen");
  choose("data", "none");
  choose("screen", "link");
  expect(doc.getElementById("overall")!.textContent).toBe("標準の手順で入れられます");
  expect(doc.querySelectorAll("h4")).toHaveLength(1);
  choose("engineer", "none");
  choose("data", "api");
  choose("roster", "csv");
  expect(doc.getElementById("details")!.textContent).toContain("つなぐ作業を頼む先が要ります。");
  expect(Array.from(doc.querySelectorAll("h4"), (node) => node.textContent)).toEqual([
    "自社のシステムを直す人",
    "サーバーを置く人",
    "確かめる人",
  ]);
  click("reset");
  expect(doc.querySelector(":checked")).toBeNull();
  expect(doc.querySelector("textarea")!.value).toBe("");
  expect(doc.getElementById("controls")!.hidden).toBe(true);
  expect(doc.getElementById("empty")!.hidden).toBe(false);
});

it("コピーと保存は判定とやることだけを使い、原文を含まない", async () => {
  const doc = open();
  choose("place", "server");
  paste(raw);
  choose("data", "api");
  const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
  Object.defineProperty(window.navigator, "clipboard", { value: { writeText } });
  click("copy");
  await vi.waitFor(() => expect(doc.getElementById("message")!.textContent).toBe("コピーしました"));
  const text = writeText.mock.calls[0]![0];
  expect(text).toContain("自社のシステムかサーバーに作業が要ります");
  expect(text).toContain("やること");
  expect(text).toContain("Docker　そのまま使えます");
  expect(text).not.toContain(raw);
  expect(text).not.toContain("3911");
  const createObjectURL = vi.fn<(blob: Blob) => string>().mockReturnValue("blob:example");
  Object.assign(doc.defaultView!.URL, { createObjectURL, revokeObjectURL: vi.fn() });
  const links: HTMLAnchorElement[] = [];
  doc.defaultView!.HTMLAnchorElement.prototype.click = function () {
    links.push(this);
  };
  click("save");
  expect(links[0]?.download).toBe("niho-install-check.txt");
  expect(links[0]?.href).toBe("blob:example");
  const reader = new doc.defaultView!.FileReader();
  const saved = await new Promise((resolve) => {
    reader.onload = () => resolve(reader.result);
    reader.readAsText(createObjectURL.mock.calls[0]![0]);
  });
  expect(saved).toBe(text);
});

it("コピーできなければ読み取り専用の文を選択する", async () => {
  const doc = open();
  choose("place", "shared");
  click("copy");
  const box = doc.querySelector<HTMLTextAreaElement>("#fallback")!;
  await vi.waitFor(() => expect(box.hidden).toBe(false));
  expect(box.readOnly).toBe(true);
  expect(box.selectionStart).toBe(0);
  expect(box.selectionEnd).toBe(box.value.length);
  expect(doc.getElementById("message")!.textContent).toBe("選択した文をコピーしてください");
});

it("外部参照がなく、CSP のハッシュが実際の中身と一致する", () => {
  const doc = open();
  expect(doc.querySelector("[src],[href]")).toBeNull();
  expect(html).not.toMatch(/https?:\/\/|@import|url\s*\(/);
  const hash = (tag: string) =>
    createHash("sha256").update(doc.querySelector(tag)!.textContent).digest("base64");
  expect(doc.querySelector("meta[http-equiv]")!.getAttribute("content")).toBe(
    "default-src 'none'; script-src 'sha256-" +
      hash("script") +
      "'; style-src 'sha256-" +
      hash("style") +
      "'; base-uri 'none'; form-action 'none'",
  );
});

it("隠す欄は、要るときまで画面に出ない", () => {
  const doc = open();
  const display = (id: string) => window.getComputedStyle(doc.getElementById(id)!).display;
  expect([display("server"), display("controls"), display("fallback")]).toEqual([
    "none",
    "none",
    "none",
  ]);
  choose("place", "server");
  expect([display("server"), display("controls")]).toEqual(["block", "block"]);
  expect(display("fallback")).toBe("none");
});
