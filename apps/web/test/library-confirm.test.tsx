// @vitest-environment jsdom
// Requires features: library
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  ConfirmBar,
  ConfirmSheet,
  type ConfirmPanel,
  type ConfirmView,
  type RequestView,
} from "../app/library/[id]/confirm";

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(),
  toast: vi.fn(),
  askConfirmationAction: vi.fn(),
  confirmAction: vi.fn(),
  endConfirmationAction: vi.fn(),
  loadAudienceAction: vi.fn(),
  remindConfirmationAction: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => mocks.toast }));
vi.mock("../app/library/actions", () => mocks);

const item = { id: "item", name: "架空の規程", revision: 3 };
const request: RequestView = {
  id: "request",
  version: "1 版",
  audience: "selected",
  userIds: ["b", "gone"],
  due: "2027/01/20",
  overdue: false,
  ended: false,
  outdated: true,
  remindedToday: false,
  confirmed: [{ name: "甲", detail: "1 版 · 2027/01/10 14:05" }],
  pending: ["乙"],
};
const view: ConfirmView = {
  mine: { due: "2027/01/20", overdue: false, by: "架空 太郎", done: null },
  versionId: "version",
  seq: null,
  latest: "2 版",
  today: "2027-01-10",
  requests: [request],
};

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  vi.resetAllMocks();
  mocks.loadAudienceAction.mockResolvedValue({
    ok: true,
    data: [
      { id: "a", name: "甲" },
      { id: "b", name: "乙" },
    ],
  });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const button = (label: string) =>
  [...host.querySelectorAll("button")].find((node) => node.textContent === label);
const settle = (run: () => void) =>
  act(async () => {
    run();
    await Promise.resolve();
  });
const press = (label: string) => settle(() => button(label)!.click());

async function open(panel: ConfirmPanel, confirm = view) {
  const onPanel = vi.fn();
  await settle(() =>
    root.render(<ConfirmSheet item={item} confirm={confirm} panel={panel} onPanel={onPanel} />),
  );
  return onPanel;
}

it("見ている版を確認し、内容が新しければ理由を出して読み直す", async () => {
  mocks.confirmAction.mockResolvedValue({ ok: false, error: "内容が新しくなりました" });
  await settle(() => root.render(<ConfirmBar itemId="item" confirm={view} />));
  expect(host.textContent).toContain("期限 2027/01/20");
  await press("確認しました");
  expect(mocks.confirmAction).toHaveBeenCalledWith({ id: "item", versionId: "version", seq: null });
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("内容が新しくなりました");
  expect(mocks.refresh).toHaveBeenCalled();
});

it("未確定の内容を確認するときは閲覧時の更新番号を送る", async () => {
  mocks.confirmAction.mockResolvedValue({ ok: true, data: null });
  await settle(() =>
    root.render(<ConfirmBar itemId="item" confirm={{ ...view, versionId: null, seq: 4 }} />),
  );
  await press("確認しました");
  expect(mocks.confirmAction).toHaveBeenCalledWith({ id: "item", versionId: null, seq: 4 });
});

it("確認した後と、求められていない人には出さない", async () => {
  for (const mine of [null, { ...view.mine!, done: "1 版 · 2027/01/10 14:05" }]) {
    await settle(() => root.render(<ConfirmBar itemId="item" confirm={{ ...view, mine }} />));
    expect(host.textContent).toBe("");
  }
});

it("人数を出してから、全員に求める", async () => {
  mocks.askConfirmationAction.mockResolvedValue({ ok: true, data: { id: "new", count: 2 } });
  const onPanel = await open("ask", { ...view, requests: [] });
  await press("2 人に確認を求める");
  expect(mocks.askConfirmationAction).toHaveBeenCalledWith({
    itemId: "item",
    revision: 3,
    audience: "readers",
    userIds: [],
    dueOn: null,
  });
  expect(onPanel).toHaveBeenCalledWith(null);
});

it("求め直すときは前の相手を選んでおき、権限を失った人は外す", async () => {
  mocks.askConfirmationAction.mockResolvedValue({ ok: true, data: { id: "new", count: 1 } });
  await open("ask");
  await press("1 人に確認を求める");
  expect(mocks.askConfirmationAction).toHaveBeenCalledWith(
    expect.objectContaining({ audience: "selected", userIds: ["b"] }),
  );
});

it("相手がいなければ求められない", async () => {
  mocks.loadAudienceAction.mockResolvedValue({ ok: true, data: [] });
  await open("ask", { ...view, requests: [] });
  expect(host.textContent).toContain("閲覧権限のある人がほかにいません");
  expect(button("確認を求める")!.getAttribute("aria-disabled")).toBe("true");
});

it("進み具合から、知らせ直し・求め直し・終了ができる", async () => {
  mocks.remindConfirmationAction.mockResolvedValue({ ok: true, data: { count: 1 } });
  mocks.endConfirmationAction.mockResolvedValue({ ok: true, data: null });
  const onPanel = await open("request");
  expect(host.textContent).toContain("確認 1 / 2 人");
  await press("未確認の人に知らせる");
  expect(mocks.toast).toHaveBeenCalledWith("1 人に知らせました");
  await press("2 版で求め直す");
  expect(onPanel).toHaveBeenLastCalledWith("ask");
  await press("依頼を終える");
  expect(host.textContent).toContain("未確認の人が 1 人います。");
  expect(mocks.endConfirmationAction).not.toHaveBeenCalled();
  await settle(() =>
    [...host.querySelectorAll("button")]
      .filter((node) => node.textContent === "依頼を終える")
      .at(-1)!
      .click(),
  );
  expect(mocks.endConfirmationAction).toHaveBeenCalledWith({ id: "item" });
});

it("終わった依頼には記録だけを出す", async () => {
  await open("request", { ...view, requests: [{ ...request, ended: true }] });
  expect(host.textContent).toContain("2027/01/10 14:05");
  for (const label of ["未確認の人に知らせる", "2 版で求め直す", "依頼を終える"])
    expect(button(label)).toBeUndefined();
});
