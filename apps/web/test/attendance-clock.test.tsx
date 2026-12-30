// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Clock } from "@/app/me/attendance/clock";
import { nextPunches, punchState, type Workday } from "@niho-finance/payroll";

const punch = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => vi.fn());
vi.mock("@/app/me/attendance/actions", () => ({ punchAction: punch }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => toast }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

describe("本人の打刻", () => {
  let host: HTMLDivElement;
  let root: Root;
  const buttons = () => Array.from(host.querySelectorAll("button"));
  const empty: Workday = { start: null, end: null, breaks: [] };
  const working = { ...empty, start: "2027-01-06T13:00:00Z" };
  function render(day: Workday, previousOpen = false) {
    const state = punchState(day);
    const next = [...nextPunches(state)];
    if (previousOpen) next.push("clock_in");
    const clock = {
      state,
      day,
      previousOpen,
      next,
      recordsAttendance: true,
      workDate: previousOpen ? "2027-01-06" : "2027-01-07",
    } as const;
    act(() => root.render(<Clock today="2027-01-07" clock={clock} />));
    return buttons().map((button) => button.textContent);
  }
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });
  it("状態に応じて押せる操作を主ボタンから並べる", () => {
    expect(render(empty)).toEqual(["出勤"]);
    expect(render(working)).toEqual(["退勤", "休憩開始"]);
    expect(render(working, true)).toEqual(["退勤", "休憩開始", "今日の出勤を記録"]);
    expect(render({ ...working, breaks: [{ start: "2027-01-06T14:00:00Z", end: null }] })).toEqual([
      "休憩終了",
    ]);
    expect(render({ ...working, end: "2027-01-06T20:00:00Z" })).toEqual([]);
  });
  it("二重に送信せず、返された時刻を表示する", async () => {
    render(empty);
    let finish!: (value: { ok: true; data: string }) => void;
    const request = new Promise((resolve) => {
      finish = resolve;
    });
    punch.mockReturnValueOnce(request);
    act(() => {
      buttons()[0]?.click();
      buttons()[0]?.click();
    });
    expect(punch).toHaveBeenCalledTimes(1);
    expect(punch).toHaveBeenCalledWith("clock_in");
    expect(buttons()[0]?.disabled).toBe(true);
    await act(async () => {
      finish({ ok: true, data: "2027-01-07T00:02:00Z" });
      await request;
    });
    expect(toast).toHaveBeenCalledWith("9:02 に出勤を記録しました");
  });
  it("通信に失敗したらもう一度押せる", async () => {
    render(empty);
    const failed = Promise.reject(new Error());
    punch.mockReturnValueOnce(failed);
    await act(async () => {
      buttons()[0]?.click();
      await expect(failed).rejects.toThrow();
    });
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      "記録できませんでした。もう一度押してください",
    );
    expect(buttons()[0]?.disabled).toBe(false);
  });
});
