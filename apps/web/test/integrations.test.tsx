// Requires features: books invoicing expenses attendance payroll
// @vitest-environment jsdom
import type { SCOPE_RESOURCES as Resources } from "@niho-finance/api";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  IntegrationDetail,
  type KeyRow,
} from "@/app/(app)/settings/integrations/[id]/integration-detail";
import { IntegrationList } from "@/app/(app)/settings/integrations/integration-list";

import { WebhookPanel } from "@/app/(app)/settings/integrations/[id]/webhook-panel";

const webhookAction = vi.hoisted(() => vi.fn());
vi.mock("@/app/(app)/settings/integrations/[id]/webhook-actions", () => ({ webhookAction }));
const actions = vi.hoisted(() => ({
  createIntegrationAction: vi.fn(),
  updateIntegrationAction: vi.fn(),
  setIntegrationActiveAction: vi.fn(),
  issueIntegrationKeyAction: vi.fn(),
  revokeIntegrationKeyAction: vi.fn(),
}));
const push = vi.hoisted(() => vi.fn());
vi.mock("@/app/(app)/settings/integrations/actions", () => actions);
vi.mock("@/components/ui/toast", () => ({ useToast: () => vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const KEY = `nf_${"a".repeat(43)}`;
const RESOURCES: typeof Resources = [
  {
    resource: "settings",
    label: "会計の設定",
    contents: "勘定科目",
    read: "settings:read",
    write: null,
  },
  {
    resource: "partners",
    label: "取引先",
    contents: null,
    read: "partners:read",
    write: "partners:write",
  },
];

describe("設定 › 外部連携", () => {
  let host: HTMLDivElement;
  let root: Root;

  const button = (label: string) => {
    const found = [...host.querySelectorAll("button")].filter((item) => item.textContent === label);
    // The last one is the button of an open dialog.
    return found.at(-1)!;
  };
  const click = (label: string) =>
    act(async () => {
      button(label).click();
      await Promise.resolve();
    });

  function renderDetail(keys: KeyRow[] = []) {
    act(() =>
      root.render(
        <IntegrationDetail
          integration={{
            id: "i",
            name: "基幹システム",
            scopes: ["partners:read"],
            isActive: true,
          }}
          resources={RESOURCES}
          keys={keys}
          keyLimit={2}
        />,
      ),
    );
  }

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
      this.open = false;
    };
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("通知の選択、署名鍵の一時表示、試験送信、再送", async () => {
    const url = "https://hooks.example.co.jp/notify";
    const names = ["partner.created", "partner.updated"];
    const rows = [
      {
        id: "delivery",
        name: "partner.created",
        date: "2027/01/01 10:00",
        attempts: 8,
        state: "stopped",
        result: "503",
      },
    ];
    const render = (saved: boolean, stoppedCount = 21, active = true, enabled = true) =>
      act(() =>
        root.render(
          <WebhookPanel
            id="i"
            names={names}
            active={active}
            stoppedCount={stoppedCount}
            endpoint={saved ? { url, names: [names[0]!], enabled } : null}
            rows={saved ? rows : []}
          />,
        ),
      );
    render(false);
    expect(host.textContent).toContain("未選択時は全件");
    const input = host.querySelector<HTMLInputElement>('input[name="url"]')!;
    input.value = url;
    act(() => host.querySelector<HTMLInputElement>('input[name="names"]')!.click());
    const key = "whsec_" + Buffer.alloc(32).toString("base64");
    webhookAction.mockResolvedValueOnce({ ok: true, data: { key } });
    await click("登録する");
    const { form } = webhookAction.mock.calls[0]![1] as { form: FormData };
    expect(form.getAll("names")).toEqual(["partner.created"]);
    expect(host.textContent).toContain(key);
    await click("閉じる");
    expect(host.textContent).not.toContain(key);
    render(true);
    expect(host.textContent).toContain("試行 8 回");
    webhookAction.mockResolvedValueOnce({ ok: true, data: { key } });
    await click("署名鍵を更新する");
    expect(host.textContent).toContain(key);
    webhookAction.mockResolvedValueOnce({ ok: true, data: { result: "204" } });
    await click("試しに送る");
    expect(host.textContent).toContain("HTTP 204");
    expect(host.textContent).toContain(key);
    webhookAction.mockResolvedValueOnce({ ok: true, data: {} });
    await click("止まった 21 件を送り直す");
    expect(webhookAction).toHaveBeenLastCalledWith("i", { type: "retry" });
    for (const [count, active, enabled] of [
      [0, true, true],
      [21, false, true],
      [21, true, false],
    ] as const) {
      render(true, count, active, enabled);
      expect(host.textContent).not.toContain("送り直す");
    }
    expect(host.textContent).not.toContain("partner.created");
  });

  const row = (id: string, revokedAt: string | null = null): KeyRow => ({
    id,
    prefix: "nf_aaaaa",
    createdAt: "2027/01/01 10:00",
    lastUsedAt: null,
    revokedAt,
  });

  it("キーの全文は発行した直後だけに出て、開き直すと出ない", async () => {
    renderDetail();
    actions.issueIntegrationKeyAction.mockResolvedValue({ ok: true, data: KEY });
    await click("キーを発行する");
    expect(actions.issueIntegrationKeyAction).toHaveBeenCalledWith("i");
    expect(host.textContent).toContain(KEY);

    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    await click("コピーする");
    expect(writeText).toHaveBeenCalledWith(KEY);

    act(() => root.render(null));
    renderDetail([row("k")]);
    expect(host.textContent).toContain("nf_aaaaa…");
    expect(host.innerHTML).not.toContain(KEY);
  });

  it("有効なキーが 2 本あるときは発行できず、失効は確かめてから行う", async () => {
    renderDetail([row("k1"), row("k2"), row("k3", "2027/01/01 11:00")]);
    expect(button("キーを発行する").disabled).toBe(true);
    expect(host.textContent).toContain("有効 2 / 2 本");
    expect(host.textContent).toContain("失効済み");

    actions.revokeIntegrationKeyAction.mockResolvedValue({ ok: true, data: null });
    act(() => host.querySelector<HTMLButtonElement>('[role="table"] button')!.click());
    expect(actions.revokeIntegrationKeyAction).not.toHaveBeenCalled();
    await act(async () => {
      host.querySelector<HTMLButtonElement>("dialog button:last-child")!.click();
      await Promise.resolve();
    });
    expect(actions.revokeIntegrationKeyAction).toHaveBeenCalledWith("i", "k1");
  });

  it("権限を対象ごとに 1 行で選び、送る", async () => {
    renderDetail();
    const boxes = [...host.querySelectorAll<HTMLInputElement>('input[name="scopes"]')];
    expect(boxes.map((box) => [box.getAttribute("aria-label"), box.checked])).toEqual([
      ["会計の設定: 読み取り", false],
      ["取引先: 読み取り", true],
      ["取引先: 書き込み", false],
    ]);
    act(() => boxes[2]!.click());
    actions.updateIntegrationAction.mockResolvedValue({
      ok: false,
      error: "権限を選び直してください",
      fieldErrors: { scopes: "権限を選び直してください" },
    });
    await click("保存する");
    const [id, form] = actions.updateIntegrationAction.mock.calls[0] as [string, FormData];
    expect([id, form.getAll("scopes")]).toEqual(["i", ["partners:read", "partners:write"]]);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("権限を選び直してください");
  });

  it("停止は確かめてから行う", async () => {
    renderDetail();
    actions.setIntegrationActiveAction.mockResolvedValue({ ok: true, data: null });
    await click("停止する");
    expect(actions.setIntegrationActiveAction).not.toHaveBeenCalled();
    await click("停止する");
    expect(actions.setIntegrationActiveAction).toHaveBeenCalledWith("i", false);
  });

  it("登録したら、キーを発行する画面へ移る", async () => {
    act(() => root.render(<IntegrationList rows={[]} resources={RESOURCES} />));
    expect(host.textContent).toContain("連携先がありません");
    await click("連携先を登録する");
    actions.createIntegrationAction.mockResolvedValue({ ok: true, data: "new" });
    await act(async () => {
      host.querySelector("form")!.requestSubmit();
      await Promise.resolve();
    });
    expect(push).toHaveBeenCalledWith("/settings/integrations/new");
  });
});
