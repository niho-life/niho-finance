// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { it, expect, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { WageFields } from "@/app/(app)/payroll/employees/wage-fields";
import { wageDefaults, wageInput } from "@/app/(app)/payroll/employees/wage-values";
import type { RunItemResultView } from "@/app/(app)/payroll/_lib/views";
import { CalculatedBase } from "@/app/(app)/payroll/runs/new/calculated-base";
import {
  restorePayrollRunDraft,
  toInput,
  type RunDraft,
} from "@/app/(app)/payroll/runs/new/run-draft";

const initial = { ...wageDefaults(), basePay: "", commuteAllowance: "" };
function Form() {
  const [value, setValue] = useState(initial);
  return (
    <WageFields
      value={value}
      officer={false}
      change={(patch) => setValue({ ...value, ...patch })}
    />
  );
}

it("給与形態の変更で単価・所定時間・通勤単位を切り替える", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const user = userEvent.setup();
  try {
    act(() => root.render(<Form />));
    const select = host.querySelector("select")!;
    expect(host.textContent).toContain("基本給");
    await act(() => user.selectOptions(select, "hourly"));
    expect(host.textContent).toContain("時給（円）");
    expect(host.textContent).toContain("1 か月の見込み額");
    expect(host.textContent).toContain("1 日あたり");
    await act(() => user.selectOptions(select, "daily"));
    expect(host.textContent).toContain("日給（円）");
    await act(() => user.selectOptions(select, "monthly"));
    expect(host.textContent).not.toContain("所定労働時間");
    expect(
      wageInput({ ...initial, payType: "daily", dailyWorkMinutes: "8:00" }).dailyWorkMinutes,
    ).toBe(480);
    expect(
      renderToStaticMarkup(<WageFields value={initial} officer change={() => {}} />),
    ).not.toContain("給与形態");
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("通勤の方法に応じて欄と課税額を更新する", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-04-01T00:00:00Z"));
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const user = userEvent.setup();
  try {
    act(() => root.render(<Form />));
    const method = host.querySelector<HTMLSelectElement>("select[id$='-method']")!;
    await act(() => user.type(host.querySelector("input[id$='-commute']")!, "160000"));
    expect(host.textContent).toContain("15 万円を超える");
    await act(() => user.selectOptions(method, "vehicle"));
    expect(host.textContent).not.toContain("運賃");
    await act(() => user.type(host.querySelector("input[id$='-km']")!, "65"));
    expect(host.textContent).toContain("非課税の限度 45,700 円 · 課税 114,300 円");
    await act(() => user.selectOptions(method, "both"));
    expect(host.textContent).toContain("運賃（月額・円）");
    await act(() => user.selectOptions(method, "transit"));
    expect(host.textContent).not.toContain("片道の距離");
    expect(host.textContent).not.toContain("15 万円を超える");
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("基本給は読み取り専用、空欄と明示した 0 円を区別して復元する", () => {
  const html = renderToStaticMarkup(<CalculatedBase value="183000" result={null} />);
  expect(html).toContain("183,000");
  expect(html).not.toContain("input");
  // The rate changed after the screen opened: the amount to be confirmed is the previewed one.
  const recomputed = { calculatedBase: "228,750", attendanceNotes: [] } as unknown;
  const changed = renderToStaticMarkup(
    <CalculatedBase value="183000" result={recomputed as RunItemResultView} />,
  );
  expect(changed).toContain("228,750");
  expect(changed).not.toContain("183,000");
  const draft: RunDraft = {
    paymentDate: "2026-12-25",
    wageCutoffDate: "",
    daysOff: "",
    extraWorkdays: "",
    premiumTiming: "next_month",
    payFromWalletId: "",
    withholdingSpecialDue: false,
    residentTaxSpecialDue: false,
    items: [
      {
        employeeId: "worker",
        payType: "hourly",
        taxablePay: "",
        commuteAllowance: "",
        residentTax: "",
        allowances: [],
        salaryCorrection: "",
        incomeTaxAdjustment: "",
        socialInsuranceAdjustment: "",
        adjustmentNote: "",
      },
    ],
  };
  const value = (input: RunDraft) => toInput("2026-12", input).items[0]?.taxablePay;
  const manual = { ...draft, items: [{ ...draft.items[0]!, taxablePay: "0" }] };
  const automatic = { ...draft, items: [{ ...draft.items[0]!, autoBase: "183000" }] };
  expect(value(draft)).toBeNull();
  expect(value(restorePayrollRunDraft(draft, manual, [], false))).toBe("0");
  expect(value(restorePayrollRunDraft(automatic, manual, [], false))).toBeNull();
  expect(value(restorePayrollRunDraft(draft, automatic, [], false))).toBeNull();
  const commute = (commuteDaily: boolean, commuteAllowance: string) =>
    toInput("2026-12", {
      ...draft,
      items: [{ ...draft.items[0]!, commuteDaily, commuteAllowance }],
    }).items[0]?.commuteAllowance;
  expect([commute(true, ""), commute(true, "0"), commute(false, "")]).toEqual([null, "0", ""]);
});
