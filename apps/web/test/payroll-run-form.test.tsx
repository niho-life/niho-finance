// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { RunForm } from "@/app/(app)/payroll/runs/new/run-form";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => vi.fn() }));
vi.mock("@/app/(app)/payroll/actions", () => ({}));
vi.mock("@/app/(app)/payroll/runs/new/attendance-actions", () => ({}));

const employees = ["架空 一郎", "架空 二郎"].map((name, index) => ({
  id: String(index),
  name,
  kind: "employee" as const,
  hiredOn: null,
  leftOn: null,
  coverageNotes: [],
}));
const draft = {
  paymentDate: "2026-12-25",
  wageCutoffDate: "2026-11-30",
  daysOff: "",
  extraWorkdays: "",
  payFromWalletId: "wallet",
  premiumTiming: "next_month" as const,
  withholdingSpecialDue: false,
  residentTaxSpecialDue: false,
  items: employees.map(({ id }, index) => ({
    employeeId: id,
    taxablePay: index ? "" : "250000",
    payType: index ? ("hourly" as const) : ("monthly" as const),
    commuteAllowance: "",
    residentTax: "",
    salaryCorrection: "",
    incomeTaxAdjustment: "",
    socialInsuranceAdjustment: "",
    adjustmentNote: "",
    allowances: [],
  })),
};
const props: ComponentProps<typeof RunForm> = {
  payMonth: "2026-12",
  payMonthLabel: "2026 年 12 月",
  employees,
  allowances: [],
  proration: "calendar",
  wallets: [{ value: "wallet", label: "普通預金" }],
  premiumTimings: [{ value: "next_month", label: "翌月控除（2026 年 11 月分）" }],
  premiumTimingLocked: true,
  defaultDraft: draft,
  initialDraft: draft,
  savedRevision: 0,
  initialPreview: {
    ok: true,
    data: {
      kind: "partial",
      issues: [
        {
          employeeId: "1",
          name: employees[1]!.name,
          field: "items.1.taxablePay",
          message: "勤怠を取り込むか、基本給を入力してください",
        },
      ],
      items: [
        {
          ...employees[0]!,
          employeeId: employees[0]!.id,
          grossPay: "250,000",
          totalDeductions: "5,000",
          netPay: "245,000",
          socialInsurance: "0",
          socialInsuranceDetail: "",
          employmentInsurance: null,
          withholdingBase: "250,000",
          incomeTax: "5,000",
          incomeTaxDetail: null,
          residentTax: "0",
          basePay: "250,000",
          commutePay: "0",
          proration: null,
          allowances: [],
          attendanceNotes: ["時間外 1 時間"],
          calculatedBase: null,
          overtimePay: "0",
        },
      ],
    },
  },
};

it("計算済みの金額を残し、不足のある入力欄に移動できる", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const user = userEvent.setup();
  const button = (text: string) =>
    [...host.querySelectorAll("button")].find((b) => b.textContent === text);
  try {
    act(() => root.render(<RunForm {...props} />));
    expect(host.querySelector('[aria-live="polite"]')?.textContent).toContain(
      "2 人中 1 人を計算済み · 入力が足りない人 1 人",
    );
    expect(host.querySelector("tbody tr")?.textContent).toContain("250,000");
    expect(host.querySelector("tbody tr")?.textContent).toContain("5,000");
    expect(host.querySelector("tbody tr")?.textContent).toContain("245,000");
    expect(host.querySelector("tbody tr:nth-child(2)")?.textContent).toContain(
      "勤怠を取り込むか、基本給を入力してください",
    );
    expect(button("確定する")?.disabled).toBe(true);
    expect(host.textContent).toContain("全員の入力がそろうと表示");
    expect(host.textContent).not.toContain("総支給の合計");
    expect(host.querySelector("summary")?.textContent).toBe(
      "支給の設定 · 支払日 2026/12/25 · 締切日 2026/11/30 · 翌月控除 · 普通預金から支払",
    );
    expect(host.querySelector("details")?.open).toBe(false);
    await act(() => user.click(button("架空 二郎")!));
    expect(document.activeElement?.getAttribute("aria-label")).toBe("架空 二郎 基本給・報酬（円）");
    expect(button("勤怠を取り込む")).toBeDefined();
    expect(button("変動の額を取り込む")).toBeUndefined();
    if (!props.initialPreview.ok) throw Error();
    const data = props.initialPreview.data;
    act(() =>
      root.render(
        <RunForm
          key="attendance"
          {...props}
          initialPreview={{
            ok: true,
            data: {
              ...data,
              attendance: {
                month: "2026-11",
                unclosed: ["1"],
                periods: [
                  {
                    employeeId: "0",
                    month: "2026-11",
                    start: "2026-11-01",
                    end: "2026-11-30",
                    applied: true,
                  },
                ],
                sources: [{ employeeId: "0", source: "closing" }],
              },
            },
          }}
        />,
      ),
    );
    expect(host.querySelector("a[href='/attendance?month=2026-11']")?.textContent).toBe(
      "勤怠を締める",
    );
    expect(button("CSVを取り込む")).toBeDefined();
    expect(host.textContent).toContain("勤怠が未締め");
    expect(host.textContent).toContain("11/01〜11/30");
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
    };
    const totals = { grossPay: "250,000", netPay: "245,000", employerTotal: "0" };
    const completeDraft = { ...draft, items: [draft.items[0]!] };
    act(() =>
      root.render(
        <RunForm
          key="complete"
          {...props}
          employees={[employees[0]!]}
          initialDraft={completeDraft}
          defaultDraft={completeDraft}
          initialPreview={{
            ok: true,
            data: {
              kind: "complete",
              items: data.items,
              attendance: {
                month: "2026-11",
                unclosed: ["0"],
                periods: [
                  {
                    employeeId: "0",
                    month: "2026-11",
                    start: "2026-10-21",
                    end: "2026-11-20",
                    applied: true,
                  },
                ],
                sources: [{ employeeId: "0", source: "csv" }],
              },
              totals: { ...totals, headcount: 1, totalDeductions: "5,000" },
              expected: totals,
              digest: "test",
              premiumMonthLabel: "2026 年 11 月分",
              differences: null,
              officerWarnings: ["架空 一郎 · 登録した手当は含めていません"],
              revisionCount: 0,
              revisionPeople: [],
              tableTitles: [],
              schedule: [],
              tableIds: { withholding: "a", kenpo: "b", pension: "c", employment: null },
              entries: {
                employer: null,
                pay: {
                  description: "給与",
                  entryDate: "2026-12-25",
                  lines: [],
                  debitTotal: "250,000",
                  creditTotal: "250,000",
                },
              },
            },
          }}
        />,
      ),
    );
    expect(button("確定する")?.disabled).toBe(false);
    await act(() => user.click(button("確定する")!));
    expect(host.querySelector("dialog[open]")?.textContent).toContain("勤怠が未締め: 架空 一郎");
    expect(host.querySelector("dialog[open]")?.textContent).toContain(
      "締切日と勤怠の期間が違う人 1 人",
    );
    expect(host.querySelector("dialog[open]")?.textContent).toContain(
      "登録した手当は含めていません",
    );
    act(() => root.render(<RunForm key="variation" {...props} />));
    act(() =>
      root.render(
        <RunForm
          {...props}
          allowances={[{ id: "extra", fixed: false, kind: "payment", name: "手当" }]}
        />,
      ),
    );
    expect(button("変動の額を取り込む")).toBeDefined();
    await act(() => user.click(button("変動の額を取り込む")!));
    expect(host.querySelector("dialog[open]")?.textContent).toContain("変動の額を取り込む");
    act(() =>
      root.render(
        <RunForm
          key="officers"
          {...props}
          employees={employees.map((person) => ({ ...person, kind: "officer" }))}
        />,
      ),
    );

    expect(button("勤怠を取り込む")).toBeUndefined();
    expect(button("変動の額を取り込む")).toBeUndefined();
  } finally {
    act(() => root.unmount());
    host.remove();
    Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
    Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
    vi.unstubAllGlobals();
  }
});
