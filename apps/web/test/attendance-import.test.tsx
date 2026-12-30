// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { it, expect, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { suggestMapping } from "@niho-finance/payroll";
import { AttendanceImport } from "@/app/(app)/payroll/runs/new/attendance-import";

const preview = vi.hoisted(() => vi.fn());
const save = vi.hoisted(() => vi.fn());
vi.mock("@/app/(app)/payroll/runs/new/attendance-actions", () => ({
  previewAttendanceAction: preview,
  saveAttendanceAction: save,
}));

it("残業列を選び、時間の形式を確認し、対応を直してから取り込む", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const user = userEvent.setup();
  const click = (name: string) =>
    act(() =>
      user.click(
        [...host.querySelectorAll("button")].find((button) => button.textContent === name)!,
      ),
    );
  const select = (label: string, value: string) =>
    act(() =>
      user.selectOptions(
        [...host.querySelectorAll("label")].find((element) =>
          element.textContent?.startsWith(label),
        )!.control!,
        value,
      ),
    );
  const names = ["氏名", "出勤日数", "残業時間", "深夜残業時間", "総労働時間"];
  const mapping = suggestMapping(names);
  const data = {
    mapping,
    step: "mapping",
    columns: names.map((name) => ({ name, values: ["1.30"], first: "1.30", numeric: true })),
    open: { ambiguous: ["残業時間", "深夜残業時間"], timeFormat: true, missing: [] },
    decisions: ["残業時間", "深夜残業時間"],
    version: "confirmed",
    needs: { scheduledDays: false, averageWorkMinutes: false },
    workdays: {},
    zeroFields: [],
    warnings: [],
    skipped: 0,
    rows: [],
  };
  preview.mockResolvedValueOnce({ ok: true, data });
  preview.mockImplementation(
    (_month: string, _file: FormData, options: { mapping: typeof mapping }) => ({
      ok: true,
      data: {
        ...data,
        step: "review",
        mapping: options.mapping,
        open: { ...data.open, ambiguous: [], timeFormat: false },
        rows: [
          {
            i: 0,
            name: "架空 花子",
            employeeId: "worker",
            employeeName: "架空 花子",
            target: { targetMinutes: 9510, targetDays: null },
            attendance: {
              attendedDays: 20,
              absentDays: 0,
              paidLeaveDays: 0,
              workedMinutes: 9600,
              withinMinutes: 0,
              overtimeMinutes: 90,
              nightMinutes: 0,
              holidayMinutes: 0,
              latenessMinutes: 0,
              over60Minutes: 0,
              paidLeaveMinutes: 0,
              scheduledDays: 20,
              averageWorkMinutes: 9600,
            },
            errors: [],
            notices: [],
          },
        ],
      },
    }),
  );
  save.mockResolvedValue({ ok: true, data: { ids: ["worker"], amounts: [] } });
  const imported = vi.fn();
  try {
    act(() => root.render(<AttendanceImport month="2026-12" onImported={imported} />));
    await click("勤怠を取り込む");
    await act(() =>
      user.upload(
        host.querySelector("input")!,
        new File(["csv"], "test.csv", { type: "text/csv" }),
      ),
    );
    expect(host.textContent).toContain("決めていない項目 3 件");
    await select("残業時間", "overtimeMinutes");
    await select("深夜残業時間", "ignore");
    await select("時間の読み方", "clock");
    expect(host.textContent).toContain("1.30 → 1:30");
    await click("この対応で確認する");
    expect((preview.mock.lastCall?.[2] as { mapping: typeof mapping }).mapping).toMatchObject({
      fields: { overtimeMinutes: ["残業時間"] },
      ignored: ["深夜残業時間"],
      timeFormat: "clock",
    });
    await click("列の対応を直す");
    await act(() => user.click(host.querySelector('[aria-label="法定外残業から残業時間を外す"]')!));
    await select("法定外残業", "残業時間");
    await click("この対応で確認する");
    expect(host.textContent).toContain("法定外残業1:30");
    expect(host.textContent).toContain("基本給の対象158:30");
    await click("1 人分を取り込む");
    expect(save.mock.lastCall?.[2] as unknown).toMatchObject({ confirmed: "confirmed" });
    expect(imported).toHaveBeenCalledWith(["worker"], expect.any(Array), []);
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
