// @vitest-environment jsdom
// Requires features: invoicing
import { afterEach, expect, it, vi } from "vitest";
import { act, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ownApi, OwnApiError } from "#finance/web";
import { defineOwn, type Access, type Finance } from "#finance/server";
import { valid, display, validateItems, type Item } from "../lib/own/items";
import { allowed } from "../lib/own/access";
import { ownValues } from "../lib/own/values";
import { sendOwn } from "../lib/own/changes";
import { OwnView } from "../lib/own/boundary";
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
  const fetch = vi.fn<typeof globalThis.fetch>();
  vi.stubGlobal("fetch", fetch);
  fetch.mockResolvedValueOnce(Response.json({ id: "v" }));
  expect(await ownApi.post("/visits", {}, { key: "k" })).toEqual({ id: "v" });
  expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get("Idempotency-Key")).toBe("k");
  fetch.mockResolvedValueOnce(
    Response.json(
      { detail: "入力を確かめてください" },
      { status: 400, headers: { "content-type": "application/problem+json" } },
    ),
  );
  await expect(ownApi.get("/visits", { on: "2027-01-01" })).rejects.toMatchObject({
    message: "入力を確かめてください",
  });
  fetch.mockRejectedValueOnce(new Error("hidden"));
  await expect(ownApi.get("/visits")).rejects.toBeInstanceOf(OwnApiError);
});
it("部品が落ちても他の部分が残る", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  function Broken(): never {
    throw new Error("hidden");
  }
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () => {
    root.render(
      <>
        <p>本体</p>
        <OwnView>
          <Broken />
        </OwnView>
      </>,
    );
    await Promise.resolve();
  });
  expect(host.textContent).toBe("本体表示できませんでした再読み込みする");
  expect(log).not.toHaveBeenCalled();
  await act(async () => {
    root.unmount();
    await Promise.resolve();
  });
});
it("本体が描き直しても、専用の画面の入力が残る", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const host = document.createElement("div");
  const root = createRoot(host);
  const draw = (label: string) =>
    act(async () => {
      root.render(
        <StrictMode>
          <OwnView>
            <input aria-label={label} />
          </OwnView>
        </StrictMode>,
      );
      await Promise.resolve();
    });
  await draw("前");
  const input = host.querySelector("input")!;
  input.value = "入力の途中";
  await draw("後");
  expect(host.querySelector("input")).toBe(input);
  expect(input.getAttribute("aria-label")).toBe("後");
  expect(host.querySelectorAll("input")).toHaveLength(1);
  expect(log).not.toHaveBeenCalled();
  await act(async () => {
    root.unmount();
    await Promise.resolve();
  });
});
const db = {} as Db;
const change = {
  id: "event",
  name: "invoice.paid",
  entity: "invoice",
  entityId: "i",
  relatedId: null,
  occurredAt: "2027-01-01T00:00:00Z",
};
it("許可していない操作と給与を断る", async () => {
  const signal = new AbortController().signal;
  for (const name of ["partners.get", "payroll.get"]) {
    await expect(
      runChangeOperation(db, ["payroll.get"], false, "e", name, {}, null, signal),
    ).rejects.toMatchObject({ code: "insufficient_scope" });
  }
});
it("時間切れの後はすべての入口を閉じる", async () => {
  vi.useFakeTimers();
  const saved: Omit<Finance, "user">[] = [];
  const own = defineOwn({
    changes: {
      "invoice.paid": {
        allow: ["invoices.get"],
        run: async (finance) => {
          expect(finance.user).toBeNull();
          saved.push(finance as Omit<Finance, "user">);
          await new Promise(() => {});
        },
      },
    },
  });
  const result = sendOwn(db, own)(change);
  await vi.advanceTimersByTimeAsync(20000);
  expect(await result).toBe("timeout");
  const finance = saved[0]!;
  await expect(finance.call("invoices.get", { id: "i" })).rejects.toMatchObject({
    name: "AbortError",
  });
  await expect(finance.sql`SELECT 1`).rejects.toMatchObject({ name: "AbortError" });
  const values = finance.values as unknown as {
    get: (on: string, id: string) => Promise<unknown>;
    set: (on: string, id: string, patch: object) => Promise<unknown>;
  };
  await expect(values.get("partner", "p")).rejects.toMatchObject({ name: "AbortError" });
  await expect(values.set("partner", "p", {})).rejects.toMatchObject({ name: "AbortError" });
});
