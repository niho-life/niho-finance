"use client";

import type { PremiumTiming, ProrationMode } from "@niho-finance/payroll";
import { formatYen, parseYenInput } from "@niho-finance/ledger";
import { INSURANCE_SETTINGS_REQUIRED, PREMIUM_TIMING_LABELS } from "@niho-finance/payroll";
import { useRouter } from "next/navigation";
import { COMMUTE_UNSET_WARNING } from "../../employees/wage-values";
import { Fragment, useEffect, useId, useRef, useState, useTransition, type ReactNode } from "react";
import { Button, ButtonLink } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Checkbox, describedBy, FormField, Input, Select } from "@/components/ui/form";
import { MoneyInput } from "@/components/ui/money-input";
import { useToast } from "@/components/ui/toast";
import { formLevelErrors, type ActionError, type ActionResult } from "@/lib/action-types";
import { Sheet } from "@/components/ui/sheet";
import { PayrollDifferences } from "../../_components/payroll-differences";
import { PayrollStage } from "../../_components/payroll-period-select";
import { EntryPreview } from "../../_components/entry-preview";
import { readAllowanceCsv } from "../../_lib/allowance-csv";
import { WORKER_KIND_LABELS } from "../../_lib/labels";
import { Result, Results } from "./run-results";
import { CalculatedBase } from "./calculated-base";
import type { RunItemResultView, RunPreviewView } from "../../_lib/views";
import {
  previewKey,
  payrollDraftDefaultDifferences,
  toInput,
  type RunDraft,
  type RunItemDraft,
} from "./run-draft";
import { AttendanceImport, type Preview } from "./attendance-import";
import {
  confirmPayrollRunAction,
  previewPayrollRunAction,
  savePayrollEditDraftAction,
} from "../../actions";

export interface RunEmployee {
  id: string;
  name: string;
  hiredOn: string | null;
  leftOn: string | null;
  kind: keyof typeof WORKER_KIND_LABELS;
  /** Coverage in the draft's premium month (before the first calculation comes back). */
  coverageNotes: string[];
  commuteUnset?: boolean;
}

type AllowanceColumn = { id: string; name: string; fixed: boolean; kind: "payment" | "deduction" };

interface PreviewState {
  key: string;
  result: ActionResult<RunPreviewView>;
}

const SETTING_FIELDS = new Set([
  "daysOff",
  "extraWorkdays",
  "paymentDate",
  "wageCutoffDate",
  "premiumTiming",
  "payFromWalletId",
  "withholdingSpecialDue",
  "residentTaxSpecialDue",
]);
/** Fields of a person drawn with an error line (`items.<n>` itself: under the name). */
const ITEM_FIELD =
  /^items\.(\d+)(\.(taxablePay|commuteAllowance|residentTax|salaryCorrection|incomeTaxAdjustment|socialInsuranceAdjustment|adjustmentNote))?$/;
const ROW_FIELD = /^(taxablePay|allowances\..+)$/;

const PREVIEW_DELAY_MS = 300;

function isAdjusted(item: RunItemDraft): boolean {
  const nonZero = (text: string) => {
    const amount = parseYenInput(text, { allowNegative: true });
    return text.trim() !== "" && amount !== 0n;
  };
  return (
    nonZero(item.salaryCorrection) ||
    nonZero(item.incomeTaxAdjustment) ||
    nonZero(item.socialInsuranceAdjustment)
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-[15px] font-extrabold">{title}</h2>
      {children}
    </section>
  );
}

/**
 * 支給の計算 (22-payroll §6.3): the settings, a block per active employee with the amounts and
 * 調整, the results recomputed by the server as you type (300 ms after the last change, stale
 * answers dropped), the tables used, the 2 entries and the deadlines; 「確定」 confirms what the
 * latest calculation showed (its table versions and totals).
 */
export function RunForm({
  attendanceEnabled = true,
  payMonth,
  payMonthLabel,
  employees,
  allowances,
  proration,
  wallets,
  premiumTimings,
  premiumTimingLocked,
  defaultDraft,
  initialDraft,
  savedRevision,
  initialPreview,
}: {
  attendanceEnabled?: boolean;
  payMonth: string;
  /** 「2026 年 12 月」 */
  payMonthLabel: string;
  employees: RunEmployee[];
  allowances: AllowanceColumn[];
  proration: ProrationMode;
  wallets: { value: string; label: string }[];
  premiumTimings: { value: PremiumTiming; label: string }[];
  premiumTimingLocked: boolean;
  /** Current employee and allowance values from the ledger, before restoring a saved draft. */
  defaultDraft: RunDraft;
  initialDraft: RunDraft;
  savedRevision: number;
  initialPreview: ActionResult<RunPreviewView>;
}) {
  const id = useId();
  const router = useRouter();
  const toast = useToast();
  const [draft, setDraft] = useState<RunDraft>(initialDraft);
  const [preview, setPreview] = useState<PreviewState>(() => ({
    key: previewKey(payMonth, initialDraft),
    result: initialPreview,
  }));
  const [submitted, setSubmitted] = useState<ActionError | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [csvErrors, setCsvErrors] = useState<string[]>([]);
  const [variationOpen, setVariationOpen] = useState(false);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [previewing, startPreview] = useTransition();
  const [confirming, startConfirm] = useTransition();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sequence = useRef(0);
  const revision = useRef(savedRevision);
  const ledgerDifferences = savedRevision
    ? payrollDraftDefaultDifferences(
        defaultDraft,
        draft,
        allowances.filter(({ fixed }) => !fixed),
      )
    : [];
  const differencesByEmployee = new Map(
    ledgerDifferences.map((difference) => [difference.employeeId, difference.fields]),
  );
  const queuedDraft = useRef<RunDraft | null>(null);
  const writingDraft = useRef(false);
  const [draftState, setDraftState] = useState(savedRevision ? "保存した下書き" : "");
  async function saveDraft(next: RunDraft) {
    queuedDraft.current = next;
    if (writingDraft.current) return;
    writingDraft.current = true;
    setDraftState("下書きを保存中…");
    try {
      while (queuedDraft.current) {
        const draft = queuedDraft.current;
        queuedDraft.current = null;
        const result = await savePayrollEditDraftAction(payMonth, draft, revision.current);
        if (!result.ok) {
          setDraftState(result.error);
          return;
        }
        revision.current = result.data;
      }
      setDraftState("下書きを保存しました");
    } catch {
      setDraftState("下書きを保存できませんでした。通信を確認してください");
    } finally {
      writingDraft.current = false;
    }
  }

  const key = previewKey(payMonth, draft);
  const upToDate = preview.key === key && !previewing;
  const result = preview.result.ok ? preview.result.data : null;
  const attendance = result?.attendance;
  const unclosed = attendanceEnabled
    ? employees.filter((person) => attendance?.unclosed.includes(person.id))
    : [];
  const closingFirst = unclosed.length > 0 && employees.some(({ kind }) => kind === "employee");
  const mismatches = attendance?.periods?.filter((p) => p.end !== draft.wageCutoffDate).length ?? 0;
  const view = result?.kind === "complete" ? result : null;
  const partial = result?.kind === "partial" ? result : null;
  const missingIds = new Set(partial?.issues.map(({ employeeId }) => employeeId));
  const settings = useRef<HTMLDetailsElement>(null);
  const unchanged = useRef<HTMLDetailsElement>(null);
  const rows = useRef<HTMLDivElement>(null);
  const stale = !upToDate;
  const shownError = submitted ?? (preview.result.ok ? null : preview.result);
  const fieldError = (field: string) =>
    shownError?.fieldErrors[field] ??
    Object.entries(shownError?.fieldErrors ?? {}).find(([key]) => key.startsWith(field + "."))?.[1];
  const settingsError = [...SETTING_FIELDS].some((field) => fieldError(field));
  useEffect(() => {
    if (settingsError && settings.current) settings.current.open = true;
  }, [shownError, settingsError]);

  const itemError = (index: number, field?: string) => {
    const path = field ? `items.${index}.${field}` : `items.${index}`;
    const issue = partial?.issues.find(
      (issue) =>
        issue.field === path ||
        (!field && issue.field.startsWith(path + ".") && !ITEM_FIELD.test(issue.field)),
    );
    if (issue) return issue.message;
    const item = draft.items[index];
    if (
      field === "taxablePay" &&
      item?.payType &&
      item.payType !== "monthly" &&
      item.autoBase === undefined &&
      !item.taxablePay.trim()
    )
      return attendance
        ? "勤怠を締めるか、CSVの取込または基本給の入力をしてください"
        : "勤怠を取り込むか、基本給を入力してください";
    if (
      field === "commuteAllowance" &&
      item?.commuteDaily &&
      item.autoCommute === undefined &&
      !item.commuteAllowance.trim()
    )
      return attendance
        ? "勤怠を締めるか、CSVの取込または当月の通勤手当の入力をしてください"
        : "勤怠を取り込むか、当月の通勤手当を入力してください";
    return shownError?.fieldErrors[path];
  };
  /** 表の行にない欄の誤り。基本給と手当は行で直せるため、内訳を開かない。 */
  const detailErrors = (index: number) => {
    const prefix = `items.${index}.`;
    return [
      ...Object.keys(shownError?.fieldErrors ?? {}),
      ...(partial?.issues.map(({ field }) => field) ?? []),
    ].some(
      (key) =>
        `${key}.` === prefix ||
        (key.startsWith(prefix) && !ROW_FIELD.test(key.slice(prefix.length))),
    );
  };
  const alerts = formLevelErrors(shownError, (field) => {
    if (SETTING_FIELDS.has(field.split(".")[0]!)) return true;
    if (field.endsWith(".employeeId")) return false;
    const match = ITEM_FIELD.exec(field);
    return match !== null && Number(match[1]) < draft.items.length;
  });
  const canConfirm =
    view !== null &&
    upToDate &&
    draft.items.every(
      (item) =>
        (item.autoBase !== undefined || item.taxablePay.trim()) &&
        (!item.commuteDaily || item.autoCommute !== undefined || item.commuteAllowance.trim()),
    );
  const rowResults = new Map(result?.items.map((item) => [item.employeeId, item]));
  const columns = allowances.filter(
    ({ id }) =>
      draft.items.some((row) =>
        row.allowances.some((entry) => entry.id === id && Boolean(parseYenInput(entry.amount))),
      ) ||
      result?.items.some((row) => row.allowances.some((entry) => entry.id === id && entry.nonzero)),
  );
  const [initialDifferences] = useState(() =>
    initialPreview.ok && initialPreview.data.kind === "complete"
      ? initialPreview.data.differences
      : null,
  );
  const changedIds = new Set(initialDifferences?.people.map(({ employeeId }) => employeeId));
  const mobileChanged = employees.flatMap((employee, index) =>
    !initialDifferences || changedIds.has(employee.id) ? [index] : [],
  );
  const mobileUnchanged = employees
    .map((_, index) => index)
    .filter((index) => !mobileChanged.includes(index));
  // 入力中の欄を移さないよう組分けは最初のままにし、足りない人がいる畳みを開く。
  const unchangedMissing = mobileUnchanged.some((index) => missingIds.has(employees[index]!.id));
  useEffect(() => {
    if (unchangedMissing && unchanged.current) unchanged.current.open = true;
  }, [unchangedMissing]);

  function change(next: RunDraft) {
    setDraft(next);
    void saveDraft(next);
    setSubmitted(null);
    const nextKey = previewKey(payMonth, next);
    // Only reformatted (e.g. 300000 → 300,000 on blur): the preview asked for already applies.
    if (nextKey === key) return;
    if (timer.current) clearTimeout(timer.current);
    const request = ++sequence.current;
    timer.current = setTimeout(() => {
      startPreview(async () => {
        const result = await previewPayrollRunAction(toInput(payMonth, next));
        if (request === sequence.current) setPreview({ key: nextKey, result });
      });
    }, PREVIEW_DELAY_MS);
  }

  const changeSettings = (patch: Partial<Omit<RunDraft, "items">>) =>
    change({ ...draft, ...patch });
  const changeItem = (index: number, patch: Partial<RunItemDraft>) =>
    change({
      ...draft,
      items: draft.items.map((item, at) => (at === index ? { ...item, ...patch } : item)),
    });

  function toggleAdjustments(employeeId: string) {
    const next = new Set(expanded);
    if (next.has(employeeId)) next.delete(employeeId);
    else next.add(employeeId);
    setExpanded(next);
  }

  function confirm() {
    if (confirming || !view || !upToDate) return;
    const input = {
      ...toInput(payMonth, draft),
      tableIds: view.tableIds,
      expected: view.expected,
      expectedDigest: view.digest,
    };
    startConfirm(async () => {
      const result = await confirmPayrollRunAction(input);
      if (!result.ok) {
        setSubmitted(result);
        return;
      }
      toast(`${result.data.payMonthLabel}の支給を確定しました`);
      router.push(`/payroll/runs/${result.data.id}`);
    });
  }

  const field = (name: string) => `${id}-${name}`;
  const paidFrom = wallets.find((wallet) => wallet.value === draft.payFromWalletId);
  const timing = premiumTimings.find((option) => option.value === draft.premiumTiming);

  function focusMissing(index: number) {
    const targets = rows.current?.querySelectorAll<HTMLElement>(`[data-payroll-row="${index}"]`);
    if (!targets) return;
    for (const selector of ['[aria-invalid="true"]', "input, textarea", "button"]) {
      for (const target of targets) {
        const input = target.querySelector<HTMLElement>(selector);
        input?.focus();
        if (document.activeElement === input) return;
      }
    }
  }

  function prorationLabel(employee: RunEmployee, result: RunItemResultView | null) {
    if (!result?.proration) return null;
    const period = employee.hiredOn?.startsWith(payMonth)
      ? `${employee.hiredOn.slice(5).replace("-", "/")} ${employee.kind === "officer" ? "就任" : "入社"}`
      : employee.leftOn?.startsWith(payMonth)
        ? `${employee.leftOn.slice(5).replace("-", "/")} 退職`
        : null;
    return [period, result.proration].filter(Boolean).join(" · ");
  }

  function allowanceCell(
    index: number,
    column: AllowanceColumn,
    result: RunItemResultView | null,
    inputId?: string,
  ) {
    const calculated = result?.allowances.find(({ id }) => id === column.id);
    if (column.fixed) return <span className="num">{calculated?.amount ?? "—"}</span>;
    const item = draft.items[index]!;
    const at = item.allowances.findIndex(({ id }) => id === column.id);
    const amount = item.allowances[at]?.amount ?? "";
    return (
      <div className="flex min-w-0 items-center gap-0.5">
        {column.kind === "deduction" ? <span aria-hidden="true">−</span> : null}
        <MoneyInput
          id={inputId}
          aria-label={`${employees[index]?.name} ${column.name}（円）`}
          aria-invalid={Boolean(itemError(index, `allowances.${at}.amount`))}
          className="w-full min-w-0"
          variant={inputId ? "control" : "cell"}
          value={amount}
          data-pay-column={inputId ? undefined : column.id}
          onValueChange={(value) => {
            const exists = item.allowances.some((entry) => entry.id === column.id);
            changeItem(index, {
              allowances: exists
                ? item.allowances.map((entry) =>
                    entry.id === column.id ? { ...entry, amount: value } : entry,
                  )
                : [...item.allowances, { id: column.id, amount: value }],
            });
          }}
        />
      </div>
    );
  }

  async function importAllowances(file: File) {
    if (file.size > 100_000) {
      setCsvErrors(["CSV は 100 KB 以下にしてください"]);
      return false;
    }
    try {
      const { errors, values } = readAllowanceCsv(
        await file.text(),
        employees,
        allowances.filter(({ fixed }) => !fixed),
      );
      setCsvErrors(errors);
      if (errors.length) return false;
      change({
        ...draft,
        items: draft.items.map((item) => ({
          ...item,
          allowances: item.allowances.map((entry) => {
            const imported = values.find(
              ({ employeeId, allowanceId }) =>
                employeeId === item.employeeId && allowanceId === entry.id,
            );
            return imported ? { ...entry, amount: imported.amount } : entry;
          }),
        })),
      });
      toast(`変動の額を ${values.length} 件取り込みました`);
      return true;
    } catch {
      setCsvErrors(["CSV を読み取れません。UTF-8 の CSV を選び直してください"]);
      return false;
    }
  }

  async function refreshAttendance(
    ids: (string | null)[],
    rows: Preview["rows"],
    amounts: { id: string; base: string | undefined; commute: string | undefined }[],
  ) {
    const next = {
      ...draft,
      items: draft.items.map((item) => {
        const imported = rows.find((row) => row.employeeId === item.employeeId);
        if (!imported) return item;
        const amount = amounts.find((row) => row.id === item.employeeId);
        return {
          ...item,
          ...(imported.target ? { taxablePay: "", autoBase: amount?.base ?? "" } : {}),
          ...(item.commuteDaily
            ? { autoCommute: amount?.commute ?? "", commuteAllowance: "" }
            : {}),
        };
      }),
    };
    setDraft(next);
    void saveDraft(next);
    if (timer.current) clearTimeout(timer.current);
    const request = ++sequence.current;
    setSubmitted(null);
    // The input is unchanged, but the shown result is not of this attendance any more.
    setPreview((current) => ({ ...current, key: "" }));
    const result = await previewPayrollRunAction(toInput(payMonth, next));
    if (request !== sequence.current) return;
    setPreview({ key: previewKey(payMonth, next), result });
    if (!result.ok || result.data.kind === "partial") {
      toast(`${ids.length} 人の勤怠を取り込みました。支給の入力を確認してください`);
      return;
    }
    const matched = result.data.items.filter(
      ({ employeeId, overtimePay }) => ids.includes(employeeId) && overtimePay !== "0",
    );
    const total = matched.reduce((sum, item) => sum + BigInt(item.overtimePay), 0n);
    toast(
      `${ids.length} 人分を取り込みました · 時間外等 ${matched.length} 人、計 ${formatYen(total)} 円`,
    );
  }

  function renderDetails(index: number, desktop = false) {
    const employee = employees[index];
    const item = draft.items[index];
    if (!employee || !item) return null;
    const result = rowResults.get(employee.id) ?? null;
    const period = attendance?.periods?.find((p) => p.employeeId === employee.id);
    const source = attendance?.sources.find((s) => s.employeeId === employee.id)?.source;
    const commute = parseYenInput(result?.commutePay ?? item.autoCommute ?? item.commuteAllowance);
    const notes = result?.coverageNotes ?? employee.coverageNotes;
    const adjusted = isAdjusted(item);
    const adjustmentError =
      itemError(index, "salaryCorrection") ??
      itemError(index, "incomeTaxAdjustment") ??
      itemError(index, "socialInsuranceAdjustment") ??
      itemError(index, "adjustmentNote");
    const showAdjustments = adjusted || expanded.has(employee.id) || Boolean(adjustmentError);
    const itemField = (name: string) => field(`${desktop ? "wide" : "compact"}-${index}-${name}`);
    return (
      <section
        key={employee.id}
        aria-labelledby={itemField("name")}
        data-payroll-row={index}
        className="flex min-w-0 flex-col gap-3 rounded-card border border-border bg-surface p-3 sm:p-4"
      >
        <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h3 id={itemField("name")} className="text-[15px] font-extrabold">
            {desktop ? `${employee.name}の内訳` : employee.name}
            {!desktop && unclosed.includes(employee) && (
              <span className="block text-sm text-muted">勤怠が未締め</span>
            )}
          </h3>
          <span className="text-[12px] font-bold text-muted">
            {WORKER_KIND_LABELS[employee.kind]}
          </span>
          <span className="text-[12px] text-muted">{notes.join(" · ")}</span>
          <span className="text-[12px] text-muted">{prorationLabel(employee, result)}</span>
        </header>
        {differencesByEmployee.get(employee.id)?.length ? (
          <p className="text-[12px] text-muted" aria-label={employee.name + " 台帳の既定との差"}>
            台帳の既定との差:{" "}
            {differencesByEmployee
              .get(employee.id)!
              .map(
                ({ label, draft: saved, defaultValue }) =>
                  label +
                  " 下書き " +
                  (saved || "未入力") +
                  " 円（台帳 " +
                  (defaultValue || "未入力") +
                  " 円）",
              )
              .join("、")}
          </p>
        ) : null}
        {itemError(index) ? (
          <p role="alert" className="text-[12px] font-bold text-danger">
            {itemError(index)}
          </p>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-3">
          <FormField
            label={employee.kind === "officer" ? "役員報酬（円）" : "基本給（円）"}
            htmlFor={itemField("taxable")}
            required={item.autoBase === undefined}
            error={itemError(index, "taxablePay")}
            help={
              item.autoBase === undefined && item.payType && item.payType !== "monthly"
                ? "入力した額には、有給休暇と割増賃金を加えません"
                : undefined
            }
          >
            {item.autoBase !== undefined ? (
              <CalculatedBase value={item.autoBase} result={result} />
            ) : (
              <MoneyInput
                id={itemField("taxable")}
                value={item.taxablePay}
                onValueChange={(taxablePay) => changeItem(index, { taxablePay })}
                {...describedBy(itemField("taxable"), {
                  error: itemError(index, "taxablePay"),
                })}
              />
            )}
          </FormField>
          <FormField
            label={
              item.commuteDaily && item.autoCommute === undefined
                ? "当月の通勤手当合計（円）"
                : "通勤手当（円）"
            }
            htmlFor={itemField("commute")}
            help={
              employee.commuteUnset && commute !== null && commute > 150000n
                ? COMMUTE_UNSET_WARNING
                : result?.taxableCommute
                  ? `うち課税 ${result.taxableCommute} 円`
                  : undefined
            }
            error={itemError(index, "commuteAllowance")}
          >
            {item.autoCommute !== undefined ? (
              <output className="num block text-right text-sm">
                {result?.commutePay ?? formatYen(BigInt(item.autoCommute))}
              </output>
            ) : (
              <MoneyInput
                id={itemField("commute")}
                value={item.commuteAllowance}
                onValueChange={(commuteAllowance) => changeItem(index, { commuteAllowance })}
                {...describedBy(itemField("commute"), {
                  error: itemError(index, "commuteAllowance"),
                })}
              />
            )}
          </FormField>
          <FormField
            label="住民税（円）"
            htmlFor={itemField("resident")}
            error={itemError(index, "residentTax")}
          >
            <MoneyInput
              id={itemField("resident")}
              value={item.residentTax}
              onValueChange={(residentTax) => changeItem(index, { residentTax })}
              {...describedBy(itemField("resident"), {
                error: itemError(index, "residentTax"),
              })}
            />
          </FormField>
        </div>
        {result?.attendanceNotes.length ? (
          <details className="min-w-0 break-words rounded-lg border border-border p-3 text-sm">
            <summary className="min-h-11 cursor-pointer font-bold">
              {source && (source === "closing" ? "締め" : "取込") + " · "}
              {period &&
                `${period.start.slice(5).replace("-", "/")}〜${period.end.slice(5).replace("-", "/")} · `}
              {result.allowances
                .filter(
                  ({ id, nonzero }) =>
                    id === "attendance-overtime" || (nonzero && id.startsWith("attendance-")),
                )
                .map(({ name, amount }) => `${name} ${amount} 円`)
                .join(" · ")}
            </summary>
            <ul className="mt-2 space-y-1 text-muted">
              {result.attendanceNotes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          </details>
        ) : source ? (
          <p className="text-sm">勤怠 · {source === "closing" ? "締め" : "取込"}</p>
        ) : null}
        {allowances.length ? (
          <div className="grid min-w-0 gap-3 sm:grid-cols-3">
            {allowances.map((column) =>
              column.fixed ? (
                <dl key={column.id}>
                  <dt className="text-sm font-bold">{column.name}（円）</dt>
                  <dd>{allowanceCell(index, column, result)}</dd>
                </dl>
              ) : (
                <FormField
                  key={column.id}
                  label={`${column.name}（円）`}
                  htmlFor={itemField(column.id)}
                >
                  {allowanceCell(index, column, result, itemField(column.id))}
                </FormField>
              ),
            )}
          </div>
        ) : null}
        <div className="flex flex-col gap-3">
          <button
            type="button"
            onClick={() => toggleAdjustments(employee.id)}
            aria-expanded={showAdjustments}
            aria-controls={itemField("adjustments")}
            disabled={adjusted || Boolean(adjustmentError)}
            className="inline-flex min-h-11 w-fit items-center gap-1 rounded-lg px-2 text-[13px] font-bold text-muted hover:bg-black/5 hover:text-text disabled:cursor-default disabled:hover:bg-transparent"
          >
            <span aria-hidden="true">{showAdjustments ? "▾" : "▸"}</span>
            {adjusted ? "調整（入力あり）" : "調整"}
          </button>
          {showAdjustments ? (
            <div
              id={itemField("adjustments")}
              className="grid gap-3 rounded-lg border border-border p-3 sm:grid-cols-2 xl:grid-cols-4"
            >
              <FormField
                label="課税支給の訂正（円）"
                htmlFor={itemField("salary-correction")}
                error={itemError(index, "salaryCorrection")}
                help="前回の支給額の差額を次回に反映します。対象月と理由を調整のメモに記録してください。"
              >
                <MoneyInput
                  id={itemField("salary-correction")}
                  allowNegative
                  value={item.salaryCorrection}
                  placeholder="0"
                  onValueChange={(salaryCorrection) => changeItem(index, { salaryCorrection })}
                  {...describedBy(itemField("salary-correction"), {
                    error: itemError(index, "salaryCorrection"),
                  })}
                />
              </FormField>
              <FormField
                label="源泉所得税の調整（円）"
                htmlFor={itemField("tax-adjustment")}
                error={itemError(index, "incomeTaxAdjustment")}
              >
                <MoneyInput
                  id={itemField("tax-adjustment")}
                  allowNegative
                  value={item.incomeTaxAdjustment}
                  placeholder="0"
                  onValueChange={(incomeTaxAdjustment) =>
                    changeItem(index, { incomeTaxAdjustment })
                  }
                  {...describedBy(itemField("tax-adjustment"), {
                    error: itemError(index, "incomeTaxAdjustment"),
                  })}
                />
              </FormField>
              <FormField
                label="社会保険料の調整（円）"
                htmlFor={itemField("social-adjustment")}
                error={itemError(index, "socialInsuranceAdjustment")}
              >
                <MoneyInput
                  id={itemField("social-adjustment")}
                  allowNegative
                  value={item.socialInsuranceAdjustment}
                  placeholder="0"
                  onValueChange={(socialInsuranceAdjustment) =>
                    changeItem(index, { socialInsuranceAdjustment })
                  }
                  {...describedBy(itemField("social-adjustment"), {
                    error: itemError(index, "socialInsuranceAdjustment"),
                  })}
                />
              </FormField>
              <FormField
                label="調整のメモ"
                htmlFor={itemField("note")}
                required={adjusted}
                error={itemError(index, "adjustmentNote")}
              >
                <Input
                  id={itemField("note")}
                  value={item.adjustmentNote}
                  maxLength={200}
                  placeholder="例: 11 月分の住民税の差額"
                  onChange={(event) =>
                    changeItem(index, { adjustmentNote: event.currentTarget.value })
                  }
                  {...describedBy(itemField("note"), {
                    error: itemError(index, "adjustmentNote"),
                  })}
                />
              </FormField>
            </div>
          ) : null}
        </div>
        <Results result={result} stale={stale} />
      </section>
    );
  }

  return (
    <div ref={rows} className="flex min-w-0 flex-col gap-6">
      <div className="grid gap-3">
        <PayrollStage current="計算中" />
        <div aria-live="polite" className="text-sm">
          {view && stale ? (
            <p>計算中…</p>
          ) : view ? (
            <p>
              {view.totals.headcount} 人 · 総支給 <b className="num">{view.totals.grossPay}</b> 円 ·
              控除 <b className="num">{view.totals.totalDeductions}</b> 円 · 差引支給{" "}
              <b className="num">{view.totals.netPay}</b> 円
              {view.differences ? ` · 前月との差 ${view.differences.grossDifference} 円` : ""}
            </p>
          ) : partial ? (
            <div className="flex flex-wrap items-center gap-x-2">
              <span>
                {stale
                  ? "計算中…"
                  : `${employees.length} 人中 ${partial.items.length} 人を計算済み · 入力が足りない人 ${missingIds.size} 人`}
              </span>
              {employees.map((employee, index) =>
                missingIds.has(employee.id) ? (
                  <Button
                    key={employee.id}
                    variant="ghost"
                    className="min-h-11 max-w-full whitespace-normal break-all underline"
                    onClick={() => focusMissing(index)}
                  >
                    {employee.name}
                  </Button>
                ) : null,
              )}
            </div>
          ) : null}
        </div>
        <div className="flex flex-wrap items-start gap-3">
          {employees.some(({ kind }) => kind === "employee") ? (
            <>
              {closingFirst && attendance ? (
                <ButtonLink
                  href={`/attendance?month=${attendance.month}`}
                  variant="primary"
                  className="min-h-11"
                >
                  勤怠を締める
                </ButtonLink>
              ) : null}
              <AttendanceImport
                month={payMonth}
                onImported={refreshAttendance}
                csvOnly={!!attendance}
              />
            </>
          ) : null}
          {allowances.some(({ fixed }) => !fixed) ? (
            <Button className="min-h-11" onClick={() => setVariationOpen(true)}>
              変動の額を取り込む
            </Button>
          ) : null}
          <Button
            variant={closingFirst ? "secondary" : "primary"}
            className="ml-auto min-h-11"
            onClick={() => {
              if (confirming) return;
              setSubmitted(null);
              setConfirmOpen(true);
            }}
            disabled={!canConfirm}
          >
            確定する
          </Button>
        </div>
        <Sheet
          open={variationOpen}
          title="変動の額を取り込む"
          onClose={() => setVariationOpen(false)}
        >
          <FormField label="変動の額（CSV）" htmlFor={field("csv")} help="従業員,項目,金額">
            <Input
              id={field("csv")}
              type="file"
              accept=".csv,text/csv"
              className="max-w-full"
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (!file) return;
                void importAllowances(file).then((imported) => {
                  if (imported) setVariationOpen(false);
                });
              }}
            />
          </FormField>
          {csvErrors.length ? (
            <ul role="alert" className="mt-3 text-sm text-danger">
              {csvErrors.map((error) => (
                <li key={error}>{error}</li>
              ))}
            </ul>
          ) : null}
        </Sheet>
      </div>
      {alerts.length > 0 ? (
        <div role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-[13px] text-danger">
          {alerts.includes(INSURANCE_SETTINGS_REQUIRED) ? (
            <a className="underline" href="/payroll/settings">
              給与の設定を開く
            </a>
          ) : null}
          {alerts.map((message) => (
            <p key={message}>{message}</p>
          ))}
        </div>
      ) : null}

      {view?.officerWarnings.length ? (
        <ul className="text-sm text-warn" role="status">
          {view.officerWarnings.map((message) => (
            <li key={message}>{message}</li>
          ))}
        </ul>
      ) : null}
      <details ref={settings} open={!premiumTimingLocked || settingsError}>
        <summary className="mb-3 min-h-11 cursor-pointer break-words py-3 text-sm font-bold">
          支給の設定 · 支払日 {draft.paymentDate.replaceAll("-", "/")}
          {draft.wageCutoffDate ? ` · 締切日 ${draft.wageCutoffDate.replaceAll("-", "/")}` : null}
          {" · "}
          {PREMIUM_TIMING_LABELS[draft.premiumTiming]}
          {" · "}
          {paidFrom ? `${paidFrom.label}から支払` : "未払金〔給与〕に計上"}
        </summary>
        <div className="grid gap-4 rounded-card border border-border bg-surface p-4 md:grid-cols-2">
          <FormField
            label="支払日"
            htmlFor={field("date")}
            required
            error={fieldError("paymentDate")}
          >
            <Input
              id={field("date")}
              type="date"
              value={draft.paymentDate}
              onChange={(event) => changeSettings({ paymentDate: event.currentTarget.value })}
              {...describedBy(field("date"), { error: fieldError("paymentDate") })}
            />
          </FormField>
          <FormField
            label="賃金締切日"
            htmlFor={field("wage-cutoff")}
            error={fieldError("wageCutoffDate")}
          >
            <Input
              id={field("wage-cutoff")}
              type="date"
              max={draft.paymentDate}
              value={draft.wageCutoffDate}
              onChange={(event) => changeSettings({ wageCutoffDate: event.currentTarget.value })}
              {...describedBy(field("wage-cutoff"), { error: fieldError("wageCutoffDate") })}
            />
          </FormField>
          <FormField
            label="社会保険料の控除"
            htmlFor={field("timing")}
            error={fieldError("premiumTiming")}
          >
            <Select
              id={field("timing")}
              value={draft.premiumTiming}
              disabled={premiumTimingLocked}
              onChange={(event) =>
                changeSettings({ premiumTiming: event.currentTarget.value as PremiumTiming })
              }
              {...describedBy(field("timing"), { error: fieldError("premiumTiming") })}
            >
              {premiumTimings.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField label="支払元" htmlFor={field("wallet")} error={fieldError("payFromWalletId")}>
            <Select
              id={field("wallet")}
              value={draft.payFromWalletId}
              onChange={(event) => changeSettings({ payFromWalletId: event.currentTarget.value })}
              {...describedBy(field("wallet"), {
                error: fieldError("payFromWalletId"),
              })}
            >
              <option value="">未払金〔給与〕に計上</option>
              {wallets.map((wallet) => (
                <option key={wallet.value} value={wallet.value}>
                  {wallet.label}
                </option>
              ))}
            </Select>
          </FormField>
          {proration === "workdays" ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <FormField
                label="今月の休日"
                htmlFor={field("days-off")}
                error={fieldError("daysOff")}
              >
                <Input
                  id={field("days-off")}
                  value={draft.daysOff}
                  onChange={(event) => changeSettings({ daysOff: event.currentTarget.value })}
                />
              </FormField>
              <FormField
                label="臨時勤務日"
                htmlFor={field("workdays")}
                error={fieldError("extraWorkdays")}
              >
                <Input
                  id={field("workdays")}
                  value={draft.extraWorkdays}
                  onChange={(event) => changeSettings({ extraWorkdays: event.currentTarget.value })}
                />
              </FormField>
            </div>
          ) : null}
          <fieldset className="flex min-w-0 flex-col gap-1">
            <legend className="mb-1 text-[12px] font-bold text-muted">
              納期の特例（承認あり）
            </legend>
            <Checkbox
              id={field("withholding-special")}
              label="源泉所得税の納期の特例"
              checked={draft.withholdingSpecialDue}
              onChange={(event) =>
                changeSettings({ withholdingSpecialDue: event.currentTarget.checked })
              }
            />
            <p className="text-sm text-muted">
              源泉所得税 {draft.withholdingSpecialDue ? "納期の特例" : "毎月納付"} · 住民税{" "}
              {draft.residentTaxSpecialDue ? "納期の特例" : "毎月納付"}
            </p>
            {fieldError("withholdingSpecialDue") || fieldError("residentTaxSpecialDue") ? (
              <p role="alert" className="text-[12px] font-bold text-danger">
                {fieldError("withholdingSpecialDue") ?? fieldError("residentTaxSpecialDue")}
              </p>
            ) : null}
            <p className="text-[12px] text-muted">納付の期限が半年ごとにまとまります</p>
          </fieldset>
        </div>
      </details>

      <Section title="全員">
        <div className="hidden overflow-x-auto rounded-card border border-border bg-surface xl:block">
          <table
            className="w-full border-collapse text-sm"
            aria-label="従業員ごとの支給（円）"
            onKeyDown={(event) => {
              if (event.key !== "Enter" || !(event.target instanceof HTMLInputElement)) return;
              const column = event.target.dataset.payColumn;
              if (!column) return;
              const cells = Array.from(
                event.currentTarget.querySelectorAll<HTMLInputElement>("[data-pay-column]"),
              ).filter((cell) => cell.dataset.payColumn === column);
              const next = cells[cells.indexOf(event.target) + 1];
              if (next) {
                event.preventDefault();
                next.focus();
                next.select();
              }
            }}
          >
            <thead className="bg-surface-2">
              <tr className="text-left">
                <th scope="col" className="p-2">
                  従業員
                </th>
                <th scope="col" className="p-2 text-right">
                  基本給・報酬（円）
                </th>
                {columns.map((column) => (
                  <th key={column.id} scope="col" className="p-2 text-right">
                    {column.name}
                  </th>
                ))}
                <th scope="col" className="p-2 text-right">
                  総支給
                </th>
                <th scope="col" className="p-2 text-right">
                  控除
                </th>
                <th scope="col" className="p-2 text-right">
                  差引支給
                </th>
              </tr>
            </thead>
            <tbody>
              {employees.map((employee, index) => {
                const item = draft.items[index];
                if (!item) return null;
                const result = rowResults.get(employee.id) ?? null;
                return (
                  <Fragment key={employee.id}>
                    <tr data-payroll-row={index} className="border-b border-border align-top">
                      <th scope="row" className="p-2 text-left">
                        <button
                          type="button"
                          className="min-h-11 text-left underline underline-offset-4"
                          onClick={() => toggleAdjustments(employee.id)}
                          aria-expanded={expanded.has(employee.id)}
                        >
                          {employee.name}
                        </button>
                        {unclosed.includes(employee) && (
                          <span className="block text-sm text-muted">勤怠が未締め</span>
                        )}
                        <span className="block font-normal text-muted">
                          {prorationLabel(employee, result)}
                        </span>
                        {differencesByEmployee.get(employee.id)?.length ? (
                          <span className="block font-normal text-muted">
                            台帳の既定との差:{" "}
                            {differencesByEmployee
                              .get(employee.id)!
                              .map(
                                ({ label, draft: saved, defaultValue }) =>
                                  label +
                                  " 下書き " +
                                  (saved || "未入力") +
                                  " 円（台帳 " +
                                  (defaultValue || "未入力") +
                                  " 円）",
                              )
                              .join("、")}
                          </span>
                        ) : null}
                        {itemError(index) ? (
                          <span role="alert" className="block text-danger">
                            {itemError(index)}
                          </span>
                        ) : null}
                      </th>
                      <td className="min-w-24 p-2">
                        {item.autoBase !== undefined ? (
                          <CalculatedBase value={item.autoBase} result={result} />
                        ) : (
                          <MoneyInput
                            variant="cell"
                            data-pay-column="base"
                            aria-label={`${employee.name} 基本給・報酬（円）`}
                            aria-invalid={Boolean(itemError(index, "taxablePay"))}
                            className="w-full"
                            value={item.taxablePay}
                            onValueChange={(taxablePay) => changeItem(index, { taxablePay })}
                          />
                        )}
                        {result?.proration && (item.payType ?? "monthly") === "monthly" ? (
                          <span className="num block text-right text-muted">{result.basePay}</span>
                        ) : null}
                        {itemError(index, "taxablePay") ? (
                          <span role="alert" className="block text-danger">
                            {itemError(index, "taxablePay")}
                          </span>
                        ) : null}
                      </td>
                      {columns.map((column) => (
                        <td key={column.id} className="min-w-24 p-2 text-right">
                          {allowanceCell(index, column, result)}
                        </td>
                      ))}
                      <td className="num p-2 text-right font-bold">{result?.grossPay ?? "—"}</td>
                      <td className="num p-2 text-right">{result?.totalDeductions ?? "—"}</td>
                      <td className="num p-2 text-right font-bold">{result?.netPay ?? "—"}</td>
                    </tr>
                    {expanded.has(employee.id) || detailErrors(index) ? (
                      <tr>
                        <td colSpan={columns.length + 5} className="py-2">
                          {renderDetails(index, true)}
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="flex min-w-0 flex-col gap-3 xl:hidden">
          {mobileChanged.map((index) => (
            <Fragment key={employees[index]?.id}>{renderDetails(index)}</Fragment>
          ))}
          {mobileUnchanged.length ? (
            <details ref={unchanged} className="min-w-0 space-y-3 text-sm">
              <summary className="min-h-11 cursor-pointer py-3 font-bold">
                前月と同じ {mobileUnchanged.length} 人
              </summary>
              {mobileUnchanged.map((index) => (
                <Fragment key={employees[index]?.id}>{renderDetails(index)}</Fragment>
              ))}
            </details>
          ) : null}
        </div>
      </Section>

      {draftState ? (
        <p className="text-sm text-muted" role="status">
          {draftState}
        </p>
      ) : null}

      {view ? <PayrollDifferences differences={view.differences} /> : null}
      {view?.revisionCount ? (
        <div className="text-sm font-bold">
          月額変更の候補 {view.revisionCount} 人（届出は速やかに）
          <ul>
            {view.revisionPeople.map((person) => (
              <li key={person.id}>
                <a className="underline" href="/payroll/annual/filings">
                  {person.name} · 算定基礎・月額変更を開く
                </a>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <Section title="作る仕訳と納付予定">
        {view ? (
          <div className={`flex flex-col gap-5 ${stale ? "opacity-60" : ""}`} aria-busy={stale}>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2 rounded-card border border-border bg-surface px-4 py-3 sm:grid-cols-5">
              <Result label="人数" value={`${view.totals.headcount} 人`} />
              <Result label="総支給の合計（円）" value={view.totals.grossPay} />
              <Result label="控除計の合計（円）" value={view.totals.totalDeductions} />
              <Result label="差引支給の合計（円）" value={view.totals.netPay} strong />
              <Result label="会社負担（円）" value={view.totals.employerTotal} />
            </dl>
            <EntryPreview entry={view.entries.pay} label="仕訳 1" />
            {view.entries.employer ? (
              <EntryPreview entry={view.entries.employer} label="仕訳 2" />
            ) : (
              <p className="text-[13px] text-muted">会社負担の社会保険料なし</p>
            )}
            <div className="flex flex-col gap-1.5">
              <h3 className="text-[13px] font-bold text-muted">納付予定</h3>
              {view.schedule.length > 0 ? (
                <ul className="rounded-card border border-border bg-surface">
                  {view.schedule.map((row) => (
                    <li
                      key={row.key}
                      className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 border-b border-border px-3.5 py-2 text-[14px] last:border-b-0"
                    >
                      <span className="font-bold">{row.categoryLabel}</span>
                      <span className="num text-[13px] text-muted">期限 {row.dueDate}</span>
                      <span className="min-w-0 text-[13px] text-muted">{row.title}</span>
                      <span className="num ml-auto font-bold">{row.amount} 円</span>
                      {row.scheduledTotal ? (
                        <span className="num w-full text-right text-[12px] text-muted">
                          この期限の合計 {row.scheduledTotal} 円（ほかの支給の分を含む）
                        </span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-[13px] text-muted">納付予定なし</p>
              )}
            </div>
            <div className="flex flex-col gap-1 text-muted">
              <h3 className="text-xs font-bold text-muted">使う表の版</h3>
              <p className="text-xs">
                {view.tableTitles.join(" / ")}
                <span className="ml-2 text-muted">社会保険料の対象月 {view.premiumMonthLabel}</span>
              </p>
            </div>
          </div>
        ) : partial ? (
          <p className="text-sm text-muted">全員の入力がそろうと表示</p>
        ) : (
          <p className="rounded-card border border-dashed border-border-2 bg-surface px-5 py-6 text-[14px]">
            {previewing ? "計算中…" : "計算結果なし"}
          </p>
        )}
      </Section>

      <ConfirmDialog
        open={confirmOpen && view !== null}
        title={`${payMonthLabel}の支給を確定します`}
        confirmLabel="確定する"
        pending={confirming}
        keepFocusWhilePending
        error={submitted?.error ?? null}
        onCancel={() => setConfirmOpen(false)}
        onConfirm={confirm}
      >
        {view ? (
          <div className="flex flex-col gap-2">
            <p className="text-sm font-bold">
              {unclosed.length ? (
                <span className="block text-danger">
                  勤怠が未締め:{" "}
                  {unclosed
                    .slice(0, 3)
                    .map((person) => person.name)
                    .join("、")}
                  {unclosed.length > 3 && ` ほか ${unclosed.length - 3} 人`}
                </span>
              ) : null}
              {mismatches > 0 && (
                <span className="block text-danger">
                  締切日と勤怠の期間が違う人 {mismatches} 人
                </span>
              )}
              {view.officerWarnings
                .filter((w) => w.endsWith("登録した手当は含めていません"))
                .map((w) => (
                  <span className="block break-all text-danger" key={w}>
                    {w}
                  </span>
                ))}
              {view.totals.headcount} 人 · 総支給 {view.totals.grossPay} 円 · 控除{" "}
              {view.totals.totalDeductions} 円 · 差引支給 {view.totals.netPay} 円 · 明細{" "}
              {view.totals.headcount} 件
            </p>
            <p>
              支払日 <span className="num font-bold">{draft.paymentDate.replaceAll("-", "/")}</span>
              {" · "}
              {paidFrom ? `${paidFrom.label}から支払` : "未払金〔給与〕に計上"}
              {timing ? ` · ${timing.label}` : null}
            </p>
            {!premiumTimingLocked ? <p>以後の支給もこの社会保険料の控除時期になります。</p> : null}
            <div>
              <p className="text-[13px] font-bold text-muted">
                仕訳 {view.entries.employer ? 2 : 1} 件
              </p>
              <ul className="text-[13px]">
                <li>
                  {view.entries.pay.description}{" "}
                  <span className="num font-bold">{view.entries.pay.debitTotal}</span> 円
                </li>
                {view.entries.employer ? (
                  <li>
                    {view.entries.employer.description}{" "}
                    <span className="num font-bold">{view.entries.employer.debitTotal}</span> 円
                  </li>
                ) : null}
              </ul>
            </div>
            {view.schedule.length > 0 ? (
              <div>
                <p className="text-[13px] font-bold text-muted">
                  納付予定 {view.schedule.length} 件
                </p>
                <ul className="text-[13px]">
                  {view.schedule.map((row) => (
                    <li key={row.key}>
                      {row.categoryLabel} · 期限 <span className="num">{row.dueDate}</span> ·{" "}
                      <span className="num font-bold">{row.amount}</span> 円
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            <p className="mt-1 rounded-lg bg-warn-soft px-3 py-2 text-[13px] text-warn">
              確定した支給・仕訳は給与の訂正欄から差額を次回支給へ反映します。取消・訂正は取引の画面からできません。納付の取消は給与
              › 毎月 › 納付の予定から行えます。
            </p>
          </div>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}
