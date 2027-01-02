import { listDirectoryEmployees } from "@niho-finance/db";
import { requirePageRole } from "@/lib/authz";
import { getPayrollEditDraft, listWallets, loadPayrollDraft, todayInJapan } from "@niho-finance/db";
import { formatYenInput } from "@niho-finance/ledger";
import {
  isYearMonth,
  employedInPayMonth,
  PREMIUM_TIMING_LABELS,
  PREMIUM_TIMINGS,
  premiumMonthFor,
  yearMonthLabel,
  yearMonthOf,
} from "@niho-finance/payroll";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { PayrollHeader } from "../../_components/payroll-header";
import { PayrollPeriod } from "../../_components/payroll-period";
import { db, loadCompanyFeatures } from "@/lib/data";
import { walletLabel } from "@/lib/format";
import { attemptPayroll } from "../../_lib/errors";
import { coverageNotes, loadRunPreview } from "../../_lib/views";
import { RunForm, type RunEmployee } from "./run-form";
import { restorePayrollRunDraft, toInput, type RunDraft } from "./run-draft";

export const metadata: Metadata = { title: "支給の計算" };

/**
 * 支給の計算と確定 (22-payroll §6.3) of `?month=YYYY-MM` (today's month when missing or invalid).
 * A confirmed month opens the confirmed run.
 */
export default async function NewPayrollRunPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requirePageRole("payroll");
  const { month } = await searchParams;
  const payMonth =
    typeof month === "string" && isYearMonth(month) ? month : yearMonthOf(todayInJapan());
  const prisma = await db();
  const [draft, missing] = await Promise.all([
    loadPayrollDraft(prisma, payMonth),
    listDirectoryEmployees(prisma, true),
  ]);
  const unregistered = missing.filter(
    (row) => row.isActive && employedInPayMonth(row.leftOn, payMonth, row.hiredOn),
  );
  if (draft.confirmedRunId) redirect(`/payroll/runs/${draft.confirmedRunId}`);
  const header = (
    <>
      <PayrollHeader section="monthly" title="給与" />
      <PayrollPeriod
        selected={{
          month: draft.payMonth,
          paymentDate: draft.input.paymentDate,
          href: `/payroll/runs/new?month=${draft.payMonth}`,
        }}
      />
      {unregistered.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-2 text-sm">
          <span className="font-bold">給与の情報が未登録</span>
          <span className="min-w-0 break-all">
            {unregistered
              .slice(0, 3)
              .map(({ name }) => name)
              .join("、")}
          </span>
          {unregistered.length > 3 && <span>ほか {unregistered.length - 3} 人</span>}
          <ButtonLink
            href={
              unregistered.length === 1
                ? `/payroll/employees/${unregistered[0]!.id}`
                : "/payroll/employees"
            }
            size="sm"
          >
            給与の情報を登録する
          </ButtonLink>
        </div>
      )}
    </>
  );

  if (draft.employees.length === 0) {
    return (
      <>
        {header}
        <EmptyState
          title="支給する従業員がいません"
          action={
            unregistered.length === 0 && (
              <ButtonLink href="/payroll/employees?add=1" variant="primary" size="sm">
                従業員を追加
              </ButtonLink>
            )
          }
        />
      </>
    );
  }

  const saved = await getPayrollEditDraft(prisma, payMonth);
  const wallets = (await listWallets(prisma)).filter((wallet) => wallet.isActive);
  const walletOptions = draft.wallets.map((wallet) => {
    const settings = wallets.find((candidate) => candidate.id === wallet.id);
    return { value: wallet.id, label: settings ? walletLabel(settings) : wallet.name };
  });
  const employees: RunEmployee[] = draft.employees.map(
    ({ employee, coverage, extraPremiumMonth }) => ({
      id: employee.id,
      name: employee.name,
      hiredOn: employee.hiredOn,
      leftOn: employee.leftOn,
      kind: employee.kind,
      commuteUnset: employee.commuteMethod === "unset",
      coverageNotes: coverageNotes(
        coverage,
        employee.kind,
        draft.premiumMonth,
        employee,
        extraPremiumMonth,
      ),
    }),
  );
  const initialDraft: RunDraft = {
    paymentDate: draft.input.paymentDate,
    wageCutoffDate: draft.input.wageCutoffDate ?? "",
    daysOff: "",
    extraWorkdays: "",
    premiumTiming: draft.input.premiumTiming,
    payFromWalletId: draft.input.payFromWalletId ?? "",
    withholdingSpecialDue: draft.input.withholdingSpecialDue,
    residentTaxSpecialDue: draft.input.residentTaxSpecialDue,
    items: draft.input.items.map((item, index) => ({
      payType: draft.employees[index]!.employee.payType,
      afterLeave: draft.employees[index]!.afterLeave,
      autoBase: draft.employees[index]!.calculatedBase?.toString(),
      autoCommute: draft.employees[index]!.calculatedCommute?.toString(),
      commuteDaily: draft.employees[index]!.employee.commuteDaily,
      employeeId: item.employeeId,
      allowances: (item.allowances ?? []).map(({ id, amount }) => ({
        id,
        amount: formatYenInput(amount),
      })),
      taxablePay: item.taxablePay === null ? "" : formatYenInput(item.taxablePay),
      commuteAllowance: item.commuteAllowance === null ? "" : formatYenInput(item.commuteAllowance),
      residentTax: formatYenInput(item.residentTax),
      salaryCorrection: "",
      incomeTaxAdjustment: "",
      socialInsuranceAdjustment: "",
      adjustmentNote: "",
    })),
  };

  const restored: RunDraft = saved
    ? restorePayrollRunDraft(initialDraft, saved.draft, draft.allowances, draft.premiumTimingLocked)
    : initialDraft;
  const initialPreview = await attemptPayroll(() =>
    loadRunPreview(prisma, toInput(draft.payMonth, restored)),
  );
  return (
    <>
      {header}
      <RunForm
        attendanceEnabled={(await loadCompanyFeatures()).attendance}
        payMonth={draft.payMonth}
        payMonthLabel={yearMonthLabel(draft.payMonth)}
        employees={employees}
        allowances={draft.allowances}
        proration={draft.settings.proration}
        wallets={walletOptions}
        premiumTimings={PREMIUM_TIMINGS.map((timing) => ({
          value: timing,
          label: `${PREMIUM_TIMING_LABELS[timing]}（${yearMonthLabel(premiumMonthFor(draft.payMonth, timing))}分）`,
        }))}
        premiumTimingLocked={draft.premiumTimingLocked}
        defaultDraft={initialDraft}
        initialDraft={restored}
        savedRevision={saved?.revision ?? 0}
        initialPreview={initialPreview}
      />
    </>
  );
}
