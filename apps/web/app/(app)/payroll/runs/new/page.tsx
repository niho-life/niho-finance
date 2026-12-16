import { requirePageRole } from "@/lib/authz";
import { getPayrollEditDraft, listWallets, loadPayrollDraft, todayInJapan } from "@niho-finance/db";
import { formatYenInput } from "@niho-finance/ledger";
import {
  isYearMonth,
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
import { db } from "@/lib/data";
import { walletLabel } from "@/lib/format";
import { attemptPayroll } from "../../_lib/errors";
import { coverageNotes, loadRunPreview } from "../../_lib/views";
import { RunForm, type RunEmployee } from "./run-form";
import { toInput, type RunDraft } from "./run-draft";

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
  await requirePageRole("accountant");
  const { month } = await searchParams;
  const payMonth =
    typeof month === "string" && isYearMonth(month) ? month : yearMonthOf(todayInJapan());
  const prisma = await db();
  const draft = await loadPayrollDraft(prisma, payMonth);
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
    </>
  );

  if (draft.employees.length === 0) {
    return (
      <>
        {header}
        <EmptyState
          title="支給する従業員がいません"
          action={
            <ButtonLink href="/payroll/employees?add=1" variant="primary" size="sm">
              従業員を追加
            </ButtonLink>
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
    items: draft.input.items.map((item) => ({
      employeeId: item.employeeId,
      allowances: (item.allowances ?? []).map(({ id, amount }) => ({
        id,
        amount: formatYenInput(amount),
      })),
      taxablePay: formatYenInput(item.taxablePay),
      commuteAllowance: formatYenInput(item.commuteAllowance),
      residentTax: formatYenInput(item.residentTax),
      salaryCorrection: "",
      incomeTaxAdjustment: "",
      socialInsuranceAdjustment: "",
      adjustmentNote: "",
    })),
  };

  const restored: RunDraft = saved
    ? {
        ...saved.draft,
        premiumTiming: draft.premiumTimingLocked
          ? initialDraft.premiumTiming
          : saved.draft.premiumTiming,
        items: initialDraft.items.map((item) => {
          const savedItem = saved.draft.items.find((row) => row.employeeId === item.employeeId);
          if (!savedItem) return item;
          const savedAmounts = new Map(savedItem.allowances.map(({ id, amount }) => [id, amount]));
          const defaultAmounts = new Map(item.allowances.map(({ id, amount }) => [id, amount]));
          return {
            ...item,
            ...savedItem,
            allowances: draft.allowances.map(({ id, fixed }) => ({
              id,
              amount: fixed
                ? (defaultAmounts.get(id) ?? "")
                : (savedAmounts.get(id) ?? defaultAmounts.get(id) ?? ""),
            })),
          };
        }),
      }
    : initialDraft;
  const initialPreview = await attemptPayroll(() =>
    loadRunPreview(prisma, toInput(draft.payMonth, restored)),
  );
  return (
    <>
      {header}
      <RunForm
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
