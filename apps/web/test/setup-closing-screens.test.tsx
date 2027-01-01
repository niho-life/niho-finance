// @vitest-environment jsdom
// Requires features: books invoicing expenses attendance payroll
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FiscalYearsTable } from "@/app/(app)/settings/fiscal-years/fiscal-years-table";
import { TransferForm } from "@/app/(app)/entries/_components/transfer-form";
import userEvent from "@testing-library/user-event";
import { FiscalYearStep } from "@/app/setup/_components/fiscal-year-step";
import { BookSetupContent } from "@/app/setup/book-setup";
import { AccountingSetup } from "@/app/setup/accounting";
import { ExternalTaxForm } from "@/components/settings/external-tax-form";
import { SettingsNavigation } from "@/components/settings/settings-form";
import { AccountingCompanySettings } from "@/app/(app)/settings/company/accounting";
import { AccountingExportSettings } from "@/app/(app)/settings/export/accounting";
import { ConsumptionTaxSheet } from "@/app/(app)/closing/_components/consumption-tax-sheet";
import { ConditionForm } from "@/app/(app)/reports/_components/condition-form";
import { ledgerPeriodOf, reportHref } from "@/app/(app)/reports/_lib/query";
import { resolveReportPeriod } from "@niho-finance/reports";
import type { EntryFormOptions, PrismaClient, SetupProgress } from "@niho-finance/db";
import { BOOK, FY1, FY2 } from "../../../packages/reports/test/fixtures/book";

const state = vi.hoisted(() => ({
  books: true,
  viewer: false,
  accountant: false,
  invoicing: false,
  attendance: false,
}));
vi.mock("next/navigation", async (original) => ({
  ...(await original<object>()),
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock("@/components/ui/modal-dialog", () => ({
  useModalDialog: vi.fn(),
  useSubmitErrors: vi.fn(),
}));
vi.mock("@/lib/data", () => ({ db: () => ({}), loadCompanyFeatures: () => state }));
vi.mock("@/lib/authz", async (original) => ({
  ...(await original<object>()),
  currentUser: () => ({
    state: "registered",
    role: state.viewer ? "viewer" : state.accountant ? "accountant" : "owner",
  }),
  payrollVisibility: () => ({ payrollDetail: true }),
}));
vi.mock("@niho-finance/db", async (original) => ({
  ...(await original<object>()),
  todayInJapan: () => "2027-04-01",
  loadReportSource: () => BOOK,
  listRecentExportsWithPackages: () => [],
  loadOpeningBalance: () => ({
    entryId: null,
    startDate: FY1.startDate,
    no: 1,
    accounts: [],
    lines: [],
  }),
  listFiscalYears: () => [FY1],
  getCompany: () => ({
    name: "架空商会",
    foundedOn: "2020-01-01",
    fiscalYearEndMonth: 3,
    invoiceBuildingName: "架空ビル",
  }),
  loadFilingShareholders: () => [],
}));
vi.mock("@/app/(app)/settings/actions", () => ({
  previewFiscalYearCloseAction: () => ({
    ok: true,
    data: { range: { from: "2027-03-01", to: "2027-03-31", direction: "close" }, count: 5 },
  }),
}));
vi.mock("@/app/(app)/_components/first-month-guide-setting", () => ({
  FirstMonthGuideSetting: () => "はじめの手順",
}));
vi.mock("@/lib/backup/status", () => ({
  readBackupStatus: () => ({ inside: null, outside: { failure: "denied" } }),
}));
vi.mock("@/app/(app)/settings/features/rows", () => ({
  loadFeatureRows: () =>
    ["invoicing", "attendance"].map((key) => ({
      key,
      label: key,
      enabled: state[key as "attendance" | "invoicing"],
      blockedBy: null,
      openCount: 0,
      contents: "",
    })),
}));

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  host = document.createElement("div");
  root = createRoot(host);
  Object.assign(state, {
    books: true,
    viewer: false,
    accountant: false,
    invoicing: false,
    attendance: false,
  });
});
afterEach(() => act(() => root.unmount()));

function render(node: ReactNode) {
  act(() => root.render(node));
}
function click(selector: string) {
  act(() => host.querySelector<HTMLElement>(selector)!.click());
}
const progress: SetupProgress = {
  ready: true,
  current: "opening",
  done: { company: true, fiscal_year: true, accounts: true, wallets: true, opening: false },
  skipped: { wallets: false, opening: false },
};
const prisma = {} as PrismaClient;

it("移行と登録番号で免税の自動選択を外し、選んだ区分は切り替えても残す", () => {
  const step = (hasRegistration: boolean) => (
    <FiscalYearStep
      key={String(hasRegistration)}
      startDate="2026-04-01"
      proposedEndDate="2027-03-31"
      fiscalYearEndMonth={3}
      proposal={{ no: 1, startDate: "2026-04-01", endDate: "2027-03-31" }}
      hasRegistration={hasRegistration}
    />
  );
  const selected = () =>
    host.querySelector<HTMLInputElement>('input[name="consumptionTax"]:checked')?.value;
  render(step(false));
  expect(selected()).toBe("exempt");
  click('input[name="startMode"]:not(:checked)');
  expect(selected()).toBeUndefined();
  click('input[name="startMode"]:not(:checked)');
  expect(selected()).toBe("exempt");
  click('input[name="consumptionTax"][value="general"]');
  click('input[name="startMode"]:not(:checked)');
  expect(selected()).toBe("general");
  render(step(true));
  expect(selected()).toBeUndefined();
  click("button");
  expect(host.textContent).toContain("消費税の区分を選んでください");
});

it("帳簿なしでも免税の既定を出し、設定では変更を戻すと保存を無効にする", () => {
  const action = vi.fn();
  render(<ExternalTaxForm defaultExempt action={action} />);
  expect(host.querySelector<HTMLInputElement>("input:checked")?.value).toBe("exempt");
  render(
    <SettingsNavigation>
      <ExternalTaxForm initial="exempt" action={action} />
    </SettingsNavigation>,
  );
  const submit = () => host.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  expect(submit().disabled).toBe(true);
  click('input[value="general"]');
  expect(submit().disabled).toBe(false);
  click('input[value="exempt"]');
  expect(submit().disabled).toBe(true);
});

it("移行の開始残高はファイルと入力を選べ、URL指定で表を開く", async () => {
  const opening = async (showBalance: boolean) =>
    renderToStaticMarkup(
      await BookSetupContent({
        prisma,
        progress,
        moving: true,
        step: "opening",
        showBalance,
      }),
    );
  const choices = await opening(false);
  expect(choices).toContain("ファイルから引き継ぐ");
  expect(choices).toContain("balance=1");
  expect(choices).toContain("開始残高を入力する");
  expect(await opening(true)).toContain("開始残高を登録");
});

it("帳簿なしの完了は使う機能の優先順に行き先を変える", async () => {
  const done = async () =>
    renderToStaticMarkup(
      await AccountingSetup({
        prisma,
        step: "complete",
        progress: {
          ...progress,
          current: "complete",
          booksOff: true,
          done: { ...progress.done, opening: true },
        },
      }),
    );
  expect(await done()).toContain("使う機能");
  expect(await done()).toContain("ホームを開く");
  state.attendance = true;
  expect(await done()).toContain("/employees?add=1");
  state.invoicing = true;
  const html = await done();
  expect(html).toContain("/invoices/new");
  expect(html).toContain("ホームを開く");
  expect(html).not.toContain("/employees?add=1");
});

it("月ごとの元帳は表示範囲を開き、前月を含む期だけを選べる", () => {
  const period = resolveReportPeriod({ period: "month" }, [FY1, FY2], "2027-04-01")!;
  expect(reportHref("ledger", ledgerPeriodOf(period))).toContain("period=year");
  const previous = resolveReportPeriod({ period: "last-month" }, [FY1, FY2], "2027-04-01")!;
  expect(reportHref("ledger", ledgerPeriodOf(previous))).toContain("fy=1&period=last-month");
  render(<ConditionForm tab="ledger" source={BOOK} period={period} />);
  const options = [...host.querySelectorAll("option")].filter((option) =>
    option.textContent?.includes("前月"),
  );
  expect(options.map((option) => option.textContent)).toEqual(["第1期 · 前月"]);
  expect(options[0]?.value).toContain("fy=1&period=last-month");
});

it("税込経理の精算は申告額と集計先を示す", () => {
  render(
    <ConsumptionTaxSheet
      fiscalYearId="year"
      endDate="2027/03/31"
      exclusive={false}
      outputTax="0"
      inputTax="0"
      suggested="100"
      suggestedFrom="filing"
      summaryHref="/closing/statements/consumption-tax?fy=1"
    />,
  );
  click("button");
  expect(host.textContent).toContain("申告の入力の額");
  expect(host.textContent).not.toContain("仮受");
  expect(host.querySelector("a")?.getAttribute("href")).toBe(
    "/closing/statements/consumption-tax?fy=1",
  );
});

it("書き出しの順と毎日の控えを確認し、閲覧には許可された節だけを出す", async () => {
  const screen = async () => {
    host.innerHTML = renderToStaticMarkup(
      await AccountingExportSettings({
        params: Promise.resolve({}),
        searchParams: Promise.resolve({}),
      }),
    );
    return [...host.querySelectorAll("h2")].map((h) => h.id);
  };
  expect(await screen()).toEqual([
    "export-journal",
    "export-package",
    "export-statements",
    "export-documents",
    "export-beancount",
    "export-backup",
    "export-recent",
  ]);
  expect(host.querySelector('section[aria-labelledby="export-backup"]')?.textContent).toContain(
    "送信に失敗しました",
  );
  expect(host.querySelectorAll("button.bg-primary")).toHaveLength(1);
  expect(host.textContent).not.toContain("書き出せるもの");
  state.viewer = true;
  expect(await screen()).toEqual([
    "export-journal",
    "export-package",
    "export-statements",
    "export-beancount",
  ]);
});

it("会計期間の締め日から対象の期を開き、月末当日も警告する", async () => {
  render(
    <FiscalYearsTable
      fiscalYears={[{ ...FY1, lockedThrough: "2027-02-28", entryCount: 5 }]}
      today="2027-03-31"
      closeNo="1"
      canManage
      openNext={false}
      founding
      nextAssessment={null}
      next={null}
      assessments={{}}
      fiscalYearEndMonth={3}
      closeOptions={{ fy1: ["2027-02-28", "2027-03-31"] }}
    />,
  );
  expect(host.textContent).toContain("締め日を変える");
  expect(host.textContent).toContain("2027/02/28");
  const select = host.querySelector<HTMLSelectElement>("dialog select")!;
  await act(async () => {
    await userEvent.selectOptions(select, "2027-03-31");
  });
  expect(host.textContent).toContain("3 月は終わっていません");
  expect(host.textContent).toContain("5 件が読み取り専用になります");
});

it("振替の日付の理由は手入力で消え、受け取った日付では表示しない", () => {
  const options = {
    fiscalYears: [{ ...FY1, lockedThrough: "2027-02-28" }],
    wallets: [],
    accounts: [],
    memoTags: [],
    taxRules: [],
  } as unknown as EntryFormOptions;
  render(<TransferForm options={options} today="2027-02-01" />);
  expect(host.textContent).toContain("今日は締め済みのため、2027/03/01 にしました");
  const input = host.querySelector<HTMLInputElement>('input[type="date"]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      input,
      "2027-03-02",
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(host.textContent).not.toContain("にしました");
  render(
    <TransferForm
      key="copy"
      options={options}
      today="2027-02-01"
      initial={{ entryDate: "2027-03-01" }}
    />,
  );
  expect(host.textContent).not.toContain("にしました");
});

it("会社情報は経理と閲覧に保存した値を見せ、経理には建物名・部署名とはじめの手順を残す", async () => {
  const screen = async () => {
    host.innerHTML = renderToStaticMarkup(await AccountingCompanySettings());
    return host.textContent;
  };
  state.invoicing = true;
  state.accountant = true;
  const accountant = await screen();
  expect(accountant).toContain("商号架空商会");
  expect(accountant).toContain("はじめの手順");
  expect([...host.querySelectorAll("input")].map((input) => input.defaultValue)).toEqual([
    "架空ビル",
  ]);
  state.accountant = false;
  state.viewer = true;
  expect(await screen()).toContain("建物名・部署名架空ビル");
  expect(host.querySelectorAll("input, button[type=submit]")).toHaveLength(0);
});
