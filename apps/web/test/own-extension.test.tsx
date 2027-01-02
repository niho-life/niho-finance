// @vitest-environment jsdom
// Requires features: invoicing
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { ownApi, OwnApiError, connectFrame, openPage } from "#finance/web";
import { type Access } from "#finance/server";
import { valid, display, validateItems, type Item } from "../lib/own/items";
import { allowed } from "../lib/own/access";
import { ownValues } from "../lib/own/values";

import { callApi, parseMessage, destination, height } from "../lib/own/frame";
import { OwnFrame } from "../lib/own/boundary";
import { runChangeOperation } from "@niho-finance/api";
import type { Db } from "@niho-finance/db";
const field = { key: "area", label: "担当地域" };
const choice = { ...field, type: "select", options: ["東", "西"] } as const;
it("項目の上限と型、廃止した選択肢を確かめる", () => {
  const cases: [Item, unknown, unknown][] = [
    [{ ...field, type: "text" }, "あ".repeat(500), "あ".repeat(501)],
    [{ ...field, type: "number" }, "-123456789012345.123456", "1.1234567"],
    [{ ...field, type: "number" }, "0", "1234567890123456"],
    [{ ...field, type: "number" }, "1", "1e2"],
    [{ ...field, type: "date" }, "2028-02-29", "2027-02-29"],
    [choice, "東", "南"],
    [{ ...field, type: "check" }, false, "false"],
  ];
  for (const [item, ok, bad] of cases) {
    expect(valid(item, ok)).toBe(true);
    expect(valid(item, bad)).toBe(false);
  }
  expect(display(choice, "南")).toBe("南（選択肢にない値）");
  expect(display({ ...field, type: "check" }, false)).toBe("無");
  expect(display(choice, undefined)).toBe("—");
  expect(() => validateItems({ partner: [choice, choice] })).toThrow();
  expect(() =>
    validateItems({ partner: Array.from({ length: 31 }, (_, i) => ({ ...choice, key: "a" + i })) }),
  ).toThrow();
  expect(() => validateItems({ entry: [{ ...choice, key: "Upper" }] })).toThrow();
});
it("画面とカードとAPIは共通の役割判定を使う", () => {
  const roles = ["owner", "accountant", "viewer", "employee", "payroll"] as const;
  for (const [i, role] of roles.entries()) {
    const user = {
      state: "registered" as const,
      email: "user@example.test",
      role: role === "payroll" ? ("accountant" as const) : role,
      payrollAccess: role === "payroll",
      name: null,
    };
    const access: Access[] = ["owner", "accountant", "viewer", "employee", "payroll"];
    const expected = ["11111", "01110", "00100", "00010", "01111"];
    expect(access.map((a) => Number(allowed(user, a))).join("")).toBe(expected[i]);
    expect(allowed(user)).toBe(role === "owner");
    expect(allowed({ ...user, payrollOnly: true }, "employee")).toBe(false);
  }
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});
it("追加の項目は本体の閲覧と経理の権限を使う", async () => {
  const user = { email: "user@example.test", role: "viewer" as const };
  const items = { partner: [choice], entry: [choice] };
  const signal = new AbortController().signal;
  for (const role of ["employee", "viewer"] as const) {
    await expect(
      ownValues({} as Db, items, { ...user, role }, signal, "partner", "p"),
    ).rejects.toMatchObject({ code: "insufficient_scope" });
    await expect(
      ownValues({} as Db, items, { ...user, role }, signal, "entry", "e", { area: "東" }),
    ).rejects.toMatchObject({ code: "insufficient_scope" });
  }
});
it("専用APIの成功と利用者向けの失敗", async () => {
  const postMessage = vi.fn();
  const port = { postMessage } as unknown as MessagePort;
  connectFrame(port);
  const result = ownApi.post("/visits", {}, { key: "k" });
  expect(postMessage).toHaveBeenCalledWith(
    JSON.stringify({
      type: "api",
      number: 1,
      path: "/visits",
      method: "POST",
      input: {},
      key: "k",
    }),
  );
  port.onmessage!(
    new MessageEvent("message", { data: { number: 1, status: 200, body: { id: "v" } } }),
  );
  expect(await result).toEqual({ id: "v" });
  const failed = ownApi.get("/visits", { on: "2027-01-01" });
  port.onmessage!(
    new MessageEvent("message", {
      data: { number: 2, status: 400, body: { detail: "入力を確かめてください" } },
    }),
  );
  await expect(failed).rejects.toBeInstanceOf(OwnApiError);
  openPage({ to: "own", id: "visits" });
  expect(postMessage).toHaveBeenLastCalledWith(
    JSON.stringify({ type: "open", to: "own", id: "visits" }),
  );
});
it("枠の通信の形と上限を確かめる", () => {
  const api = { type: "api", number: 1, method: "GET", path: "/visits?a=b" };
  for (const data of [
    api,
    { type: "height", height: 20 },
    { type: "open", to: "own", id: "visits" },
  ])
    expect(parseMessage(JSON.stringify(data))).toEqual(data);
  for (const data of [
    { ...api, method: "DELETE" },
    { ...api, path: "/../users" },
    { ...api, headers: {} },
    { ...api, number: 0 },
    { type: "open", to: "url", id: "/" },
    { type: "height", height: -1 },
    { type: "height", height: 1.5 },
    { type: "other" },
    { ...api, path: "a".repeat(1048576) },
  ])
    expect(() => parseMessage(JSON.stringify(data))).toThrow();
  expect(() => parseMessage(api)).toThrow();
  expect([height(1), height(200), height(5000)]).toEqual([80, 200, 1600]);
  const id = "0".repeat(26);
  expect(destination({ to: "partner", id }, [])).toBe("/settings/partners/" + id);
  expect(destination({ to: "own", id: "visits" }, ["/visits"])).toBe("/own/visits");
  expect(() => destination({ to: "own", id: "visits" }, [])).toThrow();
  expect(() => destination({ to: "invoice", id: "../settings" }, [])).toThrow();
});
it("宣言のある API にだけ送り、状態と本文を返す", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>();
  vi.stubGlobal("fetch", fetch);
  const call = {
    type: "api",
    number: 1,
    path: "/visits",
    method: "POST",
    input: {},
    key: "k",
  } as const;
  const send = (routes: Parameters<typeof callApi>[1]) =>
    callApi(call, routes, "test", new AbortController().signal);
  await expect(send([])).rejects.toThrow();
  await expect(send([{ method: "GET", path: "/visits" }])).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
  fetch.mockResolvedValueOnce(Response.json({ id: "v" }, { headers: { "X-Private": "hidden" } }));
  expect(await send([call])).toEqual({ reply: { number: 1, status: 200, body: { id: "v" } } });
  expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get("Idempotency-Key")).toBe("k");
});
it("本体が案内する失敗と、会社の画面に任せる失敗を分ける", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>();
  vi.stubGlobal("fetch", fetch);
  const call = { type: "api", number: 1, path: "/visits", method: "GET" } as const;
  const send = () => callApi(call, [call], "test", new AbortController().signal);
  const login = "ログインし直してください";
  const changed = "新しい版に切り替わりました。再読み込みすると、入力中の内容は消えます";
  const redirect = { type: "opaqueredirect", status: 0 } as Response;
  const release = { headers: { "X-Own-Release": "changed" } };
  for (const [response, status, notice] of [
    [new Response(null, { status: 401 }), 401, login],
    [redirect, 401, login],
    [new Response(null, { status: 409, ...release }), 409, changed],
  ] as const) {
    fetch.mockResolvedValueOnce(response);
    expect(await send()).toEqual({
      reply: { number: 1, status, body: { detail: notice } },
      notice,
    });
  }
  fetch.mockRejectedValueOnce(new Error());
  expect(await send()).toEqual({ reply: { number: 1, status: 0, body: null } });
  for (const [response, status] of [
    [new Response('{"id":'), 0],
    [Response.json(null), 200],
    [new Response("<p>", { status: 500 }), 500],
  ] as const) {
    fetch.mockResolvedValueOnce(response);
    expect(await send()).toEqual({ reply: { number: 1, status, body: null } });
  }
  fetch.mockResolvedValueOnce(new Response("<p>", { status: 502 }));
  expect(await send()).toEqual({ reply: { number: 1, status: 502, body: null } });
});
it("本文を待つ間も30秒で通信を打ち切る", async () => {
  vi.useFakeTimers();
  const call = { type: "api", number: 1, path: "/visits", method: "GET" } as const;
  const fetch = vi.fn<typeof globalThis.fetch>();
  vi.stubGlobal("fetch", fetch);
  fetch.mockImplementation((_url, options) => {
    const body = new ReadableStream({
      start(stream) {
        options!.signal!.addEventListener("abort", () => stream.error(new Error()));
      },
    });
    return Promise.resolve(new Response(body));
  });
  const result = callApi(call, [call], "test", new AbortController().signal);
  await vi.advanceTimersByTimeAsync(30000);
  expect(await result).toEqual({ reply: { number: 1, status: 0, body: null } });
});
it("API の呼び出しは 4 件ずつ送る", async () => {
  const sent: { number: number }[] = [];
  const port = {
    postMessage: (data: string) => sent.push(JSON.parse(data) as { number: number }),
  } as unknown as MessagePort;
  connectFrame(port);
  const results = Promise.all(Array.from({ length: 54 }, () => ownApi.get("/visits")));
  await expect(ownApi.get("/visits")).rejects.toThrow("処理できませんでした");
  for (let done = 0; done < 54; done++) {
    await vi.waitFor(() => expect(sent.length).toBe(Math.min(54, done + 4)));
    port.onmessage!(
      new MessageEvent("message", { data: { ...sent[done], status: 200, body: done } }),
    );
  }
  expect(await results).toEqual(Array.from({ length: 54 }, (_, i) => i));
});
it("ログインが切れても枠を残し、決まりに反する知らせで枠を閉じる", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>();
  vi.stubGlobal("fetch", fetch);
  const route = { path: "/visits", method: "GET" } as const;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const shows = (text: string) =>
    vi.waitFor(async () => {
      await act(() => Promise.resolve());
      expect(host.textContent).toBe(text);
    });
  const view = (
    <OwnFrame
      title="訪問"
      kind="card"
      name="partner"
      config={{ hash: "a", routes: [route], pages: [] }}
      props={{ id: "p", user: { id: "u", name: null, role: "owner", employeeId: null } }}
    />
  );
  act(() => root.render(view));
  const frame = host.querySelector("iframe")!;
  expect(frame.getAttribute("sandbox")).toBe("allow-scripts allow-forms");
  const inside = frame.contentWindow!;
  const post = vi.spyOn(inside, "postMessage").mockImplementation(() => {});
  const ready = (origin: string, token: string) =>
    window.dispatchEvent(
      new MessageEvent("message", { source: inside, origin, data: { type: "own-ready", token } }),
    );
  const token = frame.src.split("#")[1]!;
  ready("https://example.test", token);
  ready("null", "other");
  expect(post).not.toHaveBeenCalled();
  ready("null", token);
  ready("null", token);
  expect(post).toHaveBeenCalledOnce();
  const port = (post.mock.calls[0] as unknown as [unknown, string, [MessagePort]])[2][0];
  const replies: unknown[] = [];
  port.onmessage = ({ data }) => replies.push(data);
  const ask = (number: number) =>
    port.postMessage(JSON.stringify({ type: "api", number, ...route }));
  fetch.mockResolvedValueOnce(new Response(null, { status: 401 }));
  ask(1);
  await shows("ログインし直してください別のタブでログインする");
  expect(host.querySelector("a")).toMatchObject({
    href: location.href,
    target: "_blank",
    rel: "noopener",
  });
  expect(host.querySelector("iframe")).toBe(frame);
  fetch.mockResolvedValueOnce(Response.json([]));
  ask(2);
  await shows("");
  expect(replies).toMatchObject([{ status: 401 }, { status: 200, body: [] }]);
  ask(2);
  await shows("表示できませんでした再読み込みする");
  expect(host.querySelector("iframe")).toBeNull();
  port.close();
  act(() => root.unmount());
});
it("許可していない操作と給与を断る", async () => {
  const signal = new AbortController().signal;
  for (const name of ["partners.get", "payroll.get"]) {
    await expect(
      runChangeOperation({} as Db, ["payroll.get"], false, "e", name, {}, null, signal),
    ).rejects.toMatchObject({ code: "insufficient_scope" });
  }
});
