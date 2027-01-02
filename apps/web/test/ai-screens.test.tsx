// @vitest-environment jsdom
// Requires features: ai
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  save: vi.fn(),
  revokeAny: vi.fn(),
  start: vi.fn(),
  revoke: vi.fn(),
  approve: vi.fn(),
  deny: vi.fn(),
  toast: vi.fn(),
  assign: vi.fn(),
}));
vi.mock("@/app/(app)/settings/ai/actions", () => ({
  saveAiSettingsAction: mocks.save,
  revokeAiConnectionAction: mocks.revokeAny,
}));
vi.mock("@/app/me/ai-actions", () => ({
  startAiConnectionAction: mocks.start,
  revokeAiConnectionAction: mocks.revoke,
}));
vi.mock("@/app/connect/ai/actions", () => ({
  approveAiRequestAction: mocks.approve,
  denyAiRequestAction: mocks.deny,
}));
vi.mock("@/components/ui/toast", () => ({ useToast: () => mocks.toast }));

import { AiSettingsForm } from "@/app/(app)/settings/ai/ai-settings-form";
import { ConsentForm } from "@/app/connect/ai/consent-form";
import { AiConnections } from "@/app/me/profile/ai-connections";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("location", { assign: mocks.assign, href: "https://office.example.com/" });
  HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) {
    this.open = true;
  });
  HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) {
    this.open = false;
  });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const render = (node: ReactNode) => act(() => root.render(node));
const button = (name: string) =>
  [...document.querySelectorAll("button")].find(
    (item) => (item.getAttribute("aria-label") ?? item.textContent) === name,
  )!;
const box = (id: string) => document.getElementById(id) as HTMLInputElement | null;
const click = (element: HTMLElement | null) =>
  act(async () => {
    element?.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

describe("許可の画面", () => {
  const bound = { query: { state: "s" }, areas: ["sales", "library"], userId: "u" };
  const form = (
    <ConsentForm client="Claude" host="claude.ai" areas={["sales", "library"]} bound={bound} />
  );

  it("外した範囲を送らず、相手の画面へ戻る", async () => {
    mocks.approve.mockResolvedValue({ ok: true, data: { url: "https://claude.ai/back" } });
    render(form);
    await click(box("ai-area-library"));
    await click(button("許可する"));
    const [sent, data] = mocks.approve.mock.calls[0] as [unknown, FormData];
    expect(sent).toBe(bound);
    expect(data.getAll("areas")).toEqual(["sales"]);
    expect(mocks.assign).toHaveBeenCalledWith("https://claude.ai/back");
  });

  it("範囲が無ければ許可できない。断ると相手に伝える", async () => {
    mocks.deny.mockResolvedValue({ ok: true, data: { url: "https://claude.ai/denied" } });
    render(form);
    await click(box("ai-area-sales"));
    await click(box("ai-area-library"));
    expect(button("許可する").disabled).toBe(true);
    await click(button("許可しない"));
    expect(mocks.approve).not.toHaveBeenCalled();
    expect(mocks.assign).toHaveBeenCalledWith("https://claude.ai/denied");
  });

  it("失敗したら、その場に理由を出す", async () => {
    mocks.approve.mockResolvedValue({ ok: false, error: "許可できませんでした", fieldErrors: {} });
    render(form);
    await click(button("許可する"));
    expect(document.querySelector("[role=alert]")?.textContent).toBe("許可できませんでした");
    expect(mocks.assign).not.toHaveBeenCalled();
  });
});

describe("管理者の設定", () => {
  const users = [{ id: "u1", name: "佐藤", email: "sato@example.com", aiAccess: true }];
  const form = (customersConfirmed: boolean) => (
    <AiSettingsForm
      available={["sales", "customers"]}
      areas={["sales"]}
      customersConfirmed={customersConfirmed}
      users={users}
    />
  );

  it("顧客の範囲を選ぶと、確かめを 1 回だけ求める", async () => {
    mocks.save.mockResolvedValue({ ok: true, data: undefined });
    render(form(false));
    expect(box("ai-customers-confirmed")).toBeNull();
    await click(box("ai-area-customers"));
    expect(box("ai-customers-confirmed")?.required).toBe(true);
    await click(box("ai-customers-confirmed"));
    await click(button("保存する"));
    const data = mocks.save.mock.calls[0]![0] as FormData;
    expect(data.getAll("areas")).toEqual(["sales", "customers"]);
    expect(data.getAll("userIds")).toEqual(["u1"]);
    expect(data.get("customersConfirmed")).toBe("on");
  });

  it("確かめが済んでいれば出さない", async () => {
    render(form(true));
    await click(box("ai-area-customers"));
    expect(box("ai-customers-confirmed")).toBeNull();
  });
});

describe("登録情報の AI", () => {
  it("接続を押すと、貼り付ける URL と相手の画面を出す", async () => {
    mocks.start.mockResolvedValue({ ok: true, data: { url: "https://api.example.com/mcp" } });
    render(<AiConnections clients={[{ name: "Claude", connection: null }]} />);
    await click(button("Claude と接続"));
    expect(mocks.start).toHaveBeenCalledWith("Claude");
    expect(document.body.textContent).toContain("https://api.example.com/mcp");
    expect(
      [...document.querySelectorAll("a")].find((link) => link.textContent === "Claude を開く")
        ?.href,
    ).toBe("https://claude.ai/customize/connectors");
  });

  it("接続中の AI を、確かめてから切断する", async () => {
    mocks.revoke.mockResolvedValue({ ok: true, data: undefined });
    render(
      <AiConnections
        clients={[{ name: "ChatGPT", connection: { id: "c1", areas: "資料", lastUsedAt: null } }]}
      />,
    );
    await click(button("ChatGPT を切断"));
    expect(mocks.revoke).not.toHaveBeenCalled();
    await click(button("切断する"));
    expect(mocks.revoke).toHaveBeenCalledWith("c1");
  });
});
