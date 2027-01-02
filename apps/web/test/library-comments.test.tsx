// @vitest-environment jsdom
// Requires features: library
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CommentBox } from "../app/library/[id]/comment-box";
import { useComments, type CommentsView } from "../app/library/[id]/comments";
import { anchorOf, pageText } from "../app/library/[id]/marks";

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(),
  toast: vi.fn(),
  commentAction: vi.fn(),
  resolveCommentAction: vi.fn(),
  editCommentAction: vi.fn(),
  deleteCommentAction: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => mocks.toast }));
vi.mock("../app/library/actions", () => mocks);

const people = [
  { id: "u1", name: "鈴木 一郎" },
  { id: "u2", name: "佐藤 花子" },
];

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Element.prototype.scrollIntoView = vi.fn();
  vi.resetAllMocks();
  mocks.resolveCommentAction.mockResolvedValue({ ok: true, data: null });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const render = (node: ReactNode) => act(() => root.render(node));
const settle = (run: () => void) =>
  act(async () => {
    run();
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
const button = (label: string, within: Element = host) =>
  [...within.querySelectorAll("button")].find((item) => item.textContent === label)!;
const box = () => host.querySelector("textarea")!;
const write = (value: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      box(),
      value,
    );
    box().setSelectionRange(value.length, value.length);
    box().dispatchEvent(new Event("input", { bubbles: true }));
  });

it("読む画面と書く画面で、同じ文字として読む", () => {
  const read = document.createElement("div");
  read.innerHTML =
    "<h1>勤務</h1><p>始業は<strong>9 時</strong></p><p><br></p><ul><li><p>休憩</p></li></ul>";
  const written = document.createElement("div");
  written.innerHTML =
    '<h1>勤務</h1><p>始業は<strong>9 時</strong></p><p><br class="ProseMirror-trailingBreak"></p><ul><li><p>休憩</p></li></ul>';
  expect(pageText(read).text).toBe("勤務\n始業は9 時\n休憩\n");
  expect(pageText(written).text).toBe(pageText(read).text);
});

it("選んだ文字を、前後の文字と一緒に残す", () => {
  host.innerHTML = "<p>始業は<strong>9 時</strong>です</p><p>休憩は 1 時間</p>";
  const range = new Range();
  range.setStart(host.querySelector("strong")!.firstChild!, 0);
  range.setEnd(host.querySelectorAll("p")[1]!.firstChild!, 2);
  expect(anchorOf(host, range)).toEqual({
    quote: "9 時です\n休憩",
    before: "始業は",
    after: "は 1 時間\n",
  });
});

it("名前の一部を打つと、その人を呼べる", async () => {
  const send = vi.fn(() => Promise.resolve(true));
  render(
    <CommentBox
      label="コメントを書く"
      submit="投稿する"
      people={people}
      pending={false}
      onSubmit={send}
    />,
  );
  write("確認をお願いします@佐");
  expect([...host.querySelectorAll("[role=option]")].map((row) => row.textContent)).toEqual([
    "佐藤 花子",
  ]);
  act(() => {
    box().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(box().value).toBe("確認をお願いします@佐藤 花子 ");
  expect(host.querySelector("[role=listbox]")).toBeNull();
  await settle(() => button("投稿する").click());
  expect(send).toHaveBeenCalledWith("確認をお願いします@佐藤 花子", ["u2"]);
  expect(box().value).toBe("");
});

it("名前を消した人と、もう閲覧できない人は呼ばない", async () => {
  const send = vi.fn(() => Promise.resolve(false));
  const gone = { id: "u3", name: "架空 次郎" };
  render(
    <CommentBox
      label="コメントの変更"
      submit="変更する"
      people={people}
      initial={{ body: "@鈴木 一郎 @架空 次郎 直しました", mentions: [people[0]!, gone] }}
      pending={false}
      onSubmit={send}
    />,
  );
  write("@架空 次郎 直しました");
  await settle(() => button("変更する").click());
  expect(send).toHaveBeenCalledWith("@架空 次郎 直しました", []);
  expect(box().value).toBe("@架空 次郎 直しました");
});

const comment = {
  author: "鈴木 一郎",
  at: "2027/1/5 10:00",
  mentions: [],
  edited: false,
  deleted: false,
  canEdit: false,
  canDelete: false,
};
const view: CommentsView = {
  canComment: true,
  people,
  target: null,
  threads: [
    { ...comment, id: "a", body: "ここは 10 時では", anchor: null, resolved: null, replies: [] },
    {
      ...comment,
      id: "b",
      body: "済んだ話",
      anchor: null,
      resolved: "2027/1/6 9:00 佐藤 花子が解決",
      replies: [{ ...comment, id: "b2", body: "直しました" }],
    },
  ],
};

function Page({ target = null }: { target?: string | null }) {
  const comments = useComments({
    itemId: "i1",
    view: { ...view, target },
    page: { current: null },
    marked: false,
  });
  return (
    <>
      {comments.button}
      {comments.panel}
    </>
  );
}

it("未解決の数を出し、解決済みにできる", async () => {
  render(<Page />);
  expect(host.querySelector("aside")).toBeNull();
  act(() => button("コメント1").click());
  const first = host.querySelector("article")!;
  expect(first.textContent).toContain("ここは 10 時では");
  await settle(() => button("解決済みにする", first).click());
  expect(mocks.resolveCommentAction).toHaveBeenCalledWith({ id: "a", resolved: true });
  expect(mocks.refresh).toHaveBeenCalledOnce();
});

it("知らせから開くと、解決済みのコメントでも見える", () => {
  render(<Page target="b2" />);
  expect(host.querySelector("details")!.open).toBe(true);
  expect(host.querySelector("article[aria-current]")!.textContent).toContain("直しました");
});
