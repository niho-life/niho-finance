// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DayEditor } from "@/components/attendance/day-editor";
import type { AttendanceDay, AttendanceMonth } from "@/components/attendance/month";

const saveDay = vi.hoisted(() => vi.fn());
vi.mock("@/app/(app)/attendance/actions", () => ({ saveDayAction: saveDay }));
vi.mock("@/app/me/attendance/actions", () => ({ requestCorrectionAction: vi.fn() }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

describe("勤務の修正", () => {
  let host: HTMLDivElement;
  let root: Root;
  const terms = {
    startMinutes: 540,
    endMinutes: 1080,
    breakMinutes: 60,
  } as AttendanceMonth["terms"];
  const row = {
    workDate: "2027-01-06",
    scheduled: true,
    editable: true,
    source: "punch",
    revision: 2,
    problems: [],
    minutes: null,
    corrections: [],
    day: {
      start: "2027-01-06T00:00:00.000Z",
      end: null,
      breaks: [{ start: "2027-01-06T03:00:00.000Z", end: null }],
    },
  } as unknown as AttendanceDay;
  const field = (name: string) =>
    document.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
  const open = (active: boolean) =>
    act(() =>
      root.render(
        <DayEditor row={row} terms={terms} employeeId="e1" active={active} onClose={vi.fn()} />,
      ),
    );
  function type(input: HTMLInputElement, value: string) {
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    Object.defineProperties(HTMLDialogElement.prototype, {
      showModal: { configurable: true, value: vi.fn() },
      close: { configurable: true, value: vi.fn() },
    });
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
    Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
    vi.unstubAllGlobals();
  });

  it("本人は勤務なしの理由だけを選び、会社は日の区分も選ぶ", () => {
    act(() => root.render(<DayEditor row={row} terms={terms} active={false} onClose={vi.fn()} />));
    act(() => field("noWork").click());
    expect(host.querySelector("select[name=leave]")?.textContent).toContain("有給休暇");
    expect(host.querySelector("select[name=dayType]")).toBeNull();
    open(false);
    expect(host.querySelector("select[name=dayType]")?.textContent).toContain("所定どおり");
  });

  it("勤務中は退勤と最後の休憩の終わりを空のまま保存できる", () => {
    open(true);
    expect(field("start").required).toBe(true);
    expect(field("end").value).toBe("");
    expect(field("end").required).toBe(false);
    expect(field("breakEnd").required).toBe(false);
    type(field("end"), "18:00");
    expect(field("breakEnd").required).toBe(true);
  });

  it("勤務中でなければ退勤と休憩の終わりを求める", () => {
    open(false);
    expect(field("end").required).toBe(true);
    expect(field("breakEnd").required).toBe(true);
  });
});
