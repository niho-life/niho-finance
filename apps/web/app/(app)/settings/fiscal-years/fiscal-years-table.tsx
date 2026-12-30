"use client";

import type { ClosePreview, FiscalYearSettings } from "@niho-finance/db";
import {
  ACCOUNTING_METHOD_LABELS,
  TAXABLE_SALES_LIMIT,
  ACCOUNTING_METHODS,
  CONSUMPTION_TAX_METHOD_LABELS,
  CONSUMPTION_TAX_METHODS,
  defaultAccountingMethod,
  displayDate,
  FISCAL_YEAR_STATUS_LABELS,
  type AccountingMethod,
  type CalendarDate,
  type ConsumptionTaxMethod,
  type ConsumptionTaxAssessment,
  type FiscalYearPeriod,
} from "@niho-finance/ledger";
import Link from "next/link";
import { useId, useRef, useState, useTransition } from "react";
import { SaveStatus, type SaveState } from "@/components/settings/inline";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { FormField, Input, Select, Textarea } from "@/components/ui/form";
import { Sheet } from "@/components/ui/sheet";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";
import type { ActionError } from "@/lib/action-types";
import { formatDate, formatPeriod, formatYenDisplay } from "@/lib/format";
import {
  closeFiscalYearAction,
  createNextFiscalYearAction,
  previewFiscalYearCloseAction,
  saveFiscalYearInvoiceRegistrationAction,
  updateFiscalYearAction,
} from "../actions";
import { FiscalYearPeriodSheet } from "./period-sheet";

interface TaxValues {
  consumptionTax: ConsumptionTaxMethod;
  accountingMethod: AccountingMethod;
}

/** Exempt → tax-inclusive; leaving exempt → tax-exclusive by default; otherwise kept. */
function nextValues(current: TaxValues, consumptionTax: ConsumptionTaxMethod): TaxValues {
  if (consumptionTax === "exempt") return { consumptionTax, accountingMethod: "tax_inclusive" };
  if (current.consumptionTax === "exempt") {
    return { consumptionTax, accountingMethod: defaultAccountingMethod(consumptionTax) };
  }
  return { consumptionTax, accountingMethod: current.accountingMethod };
}

const COLUMNS = {
  columns: "minmax(0,1.4fr) minmax(0,.8fr) minmax(0,1fr)",
  mobileColumns: "minmax(0,1fr) minmax(0,1fr)",
};

/** What a change of the close affects, as the sheet and the confirmation say it (11 §7). */
function impactText(preview: ClosePreview): string | null {
  const range = preview.range;
  if (!range) return null;
  const period = `${displayDate(range.from)}〜${displayDate(range.to)} の仕訳 ${preview.count} 件`;
  return range.direction === "close"
    ? `${period}が読み取り専用になります`
    : `${period}が再び登録・取消できるようになります`;
}

/**
 * 締め (11 §7): a month end from the select (or 締めない), its impact, the reason (required to move
 * it back), then a confirmation. Mounted while open, so it always starts from the saved close.
 */
function CloseSheet({
  year,
  options,
  onClose,
}: {
  year: FiscalYearSettings;
  options: readonly CalendarDate[];
  onClose: () => void;
}) {
  const id = useId();
  const toast = useToast();
  const current = year.lockedThrough ?? "";
  const [value, setValue] = useState<string>(current);
  const [reason, setReason] = useState("");
  const [preview, setPreview] = useState<
    ClosePreview & { bookChecks?: { count: number; amount: bigint } }
  >({ range: null, count: 0 });
  const [error, setError] = useState<ActionError | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [previewing, startPreview] = useTransition();
  const [saving, startSave] = useTransition();
  const sequence = useRef(0);

  function choose(next: string) {
    setValue(next);
    setError(null);
    sequence.current += 1;
    const request = sequence.current;
    startPreview(async () => {
      const result = await previewFiscalYearCloseAction(year.id, next);
      if (request !== sequence.current) return;
      if (result.ok) setPreview(result.data);
      else {
        setPreview({ range: null, count: 0 });
        setError(result);
      }
    });
  }

  const direction = preview.range?.direction ?? null;
  const impact = impactText(preview);
  const date = value ? displayDate(value as CalendarDate) : null;
  const title =
    direction === "close"
      ? `第 ${year.no} 期を ${date ?? ""} まで締めます`
      : date
        ? `第 ${year.no} 期の締めを ${date} に戻します`
        : `第 ${year.no} 期の締めを外します`;
  const verb = direction === "reopen" ? "締めを戻す" : "締める";
  const changed = value !== current && direction !== null && !previewing;

  function save() {
    startSave(async () => {
      const result = await closeFiscalYearAction(year.id, { lockedThrough: value, reason });
      if (!result.ok) {
        setError(result);
        setConfirming(false);
        return;
      }
      toast(
        direction === "close"
          ? `第 ${year.no} 期を ${date ?? ""} まで締めました`
          : date
            ? `第 ${year.no} 期の締めを ${date} に戻しました`
            : `第 ${year.no} 期の締めを外しました`,
      );
      onClose();
    });
  }

  const formError =
    error && !error.fieldErrors.reason && !error.fieldErrors.lockedThrough ? error.error : null;

  return (
    <Sheet
      open
      onClose={onClose}
      title={`第 ${year.no} 期の締め`}
      description={formatPeriod(year.startDate, year.endDate)}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            キャンセル
          </Button>
          <Button variant="primary" disabled={!changed} onClick={() => setConfirming(true)}>
            {verb}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <FormField
          label="締め日"
          htmlFor={`${id}-date`}
          error={error?.fieldErrors.lockedThrough}
          help={options.length === 0 ? "まだ締められる月末がありません" : undefined}
        >
          <Select
            id={`${id}-date`}
            value={value}
            onChange={(event) => choose(event.currentTarget.value)}
          >
            <option value="">締めない</option>
            {options.map((option) => (
              <option key={option} value={option}>
                {displayDate(option)}
              </option>
            ))}
          </Select>
        </FormField>
        <p aria-live="polite" className="min-h-5 text-[14px]">
          {previewing ? (
            <span className="text-muted">件数を数えています…</span>
          ) : impact ? (
            <span className="font-bold">{impact}</span>
          ) : (
            <span className="text-muted">締め日は変わりません</span>
          )}
        </p>
        <FormField
          label="理由"
          htmlFor={`${id}-reason`}
          required={direction === "reopen"}
          error={error?.fieldErrors.reason}
          help={direction === "reopen" ? "締めを戻すときは理由を残します" : "任意"}
        >
          <Textarea
            id={`${id}-reason`}
            value={reason}
            maxLength={500}
            onChange={(event) => {
              setReason(event.currentTarget.value);
              if (error?.fieldErrors.reason) setError(null);
            }}
          />
        </FormField>
        {formError ? (
          <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-[13px] text-danger">
            {formError}
          </p>
        ) : null}
      </div>
      <ConfirmDialog
        open={confirming}
        title={title}
        confirmLabel={verb}
        pending={saving}
        onCancel={() => setConfirming(false)}
        onConfirm={save}
      >
        {impact ? <p className="font-bold">{impact}</p> : null}
        {direction === "close" ? (
          <p>
            締め日までの仕訳は登録・取消・訂正できなくなります。訂正と取消の仕訳は、開いている最初の日に登録します。
          </p>
        ) : null}
        {direction === "close" && preview.bookChecks?.count ? (
          <p className="mt-2 text-[13px] text-muted">
            未確認の点検 {preview.bookChecks.count} 件（合計{" "}
            {formatYenDisplay(preview.bookChecks.amount)} 円）
          </p>
        ) : null}
        {reason.trim() ? (
          <p className="mt-2 text-[13px] text-muted">理由: {reason.trim()}</p>
        ) : null}
      </ConfirmDialog>
    </Sheet>
  );
}

function PeriodLock({
  year,
  options,
}: {
  year: FiscalYearSettings;
  options: readonly CalendarDate[];
}) {
  const [open, setOpen] = useState(false);
  if (year.status === "closed") return <p className="text-muted">締め済み</p>;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="num text-muted">締め日 {formatDate(year.lockedThrough)}</span>
      <Button size="sm" onClick={() => setOpen(true)} aria-label={`第 ${year.no} 期の締め`}>
        締め
      </Button>
      {open ? <CloseSheet year={year} options={options} onClose={() => setOpen(false)} /> : null}
    </div>
  );
}

function TaxAssessmentDetails({
  year,
  assessment,
}: {
  year: FiscalYearSettings;
  assessment: ConsumptionTaxAssessment;
}) {
  const key = useId();
  const toast = useToast();
  const stored =
    year.invoiceRegistrationApplies === null || year.invoiceRegistrationApplies === undefined
      ? "company"
      : year.invoiceRegistrationApplies
        ? "registered"
        : "unregistered";
  const [pending, startTransition] = useTransition();
  const amount = (value: bigint) => `${formatYenDisplay(value)} 円`;
  return (
    <section className="grid gap-2 border-t border-border py-3 text-sm">
      <h3 className="font-semibold">第 {year.no} 期</h3>
      {assessment.taxable === null && <p>{missingAssessment(assessment)}</p>}
      {assessment.capital !== undefined && (
        <p>期首の資本金 · {amount(assessment.capital)} · 帳簿</p>
      )}
      {assessment.capital !== undefined && assessment.capital >= TAXABLE_SALES_LIMIT && (
        <p>期首の資本金が 1,000 万円以上のため、課税事業者です</p>
      )}
      {assessment.missingBasis ? (
        assessment.taxable === null ? null : (
          <p>
            基準期間の売上が未入力です{" "}
            <Link className="underline" href="/settings/fiscal-years/pre-book">
              導入前の期を入力
            </Link>
          </p>
        )
      ) : assessment.basis ? (
        <div>
          <p>基準期間 · {amount(assessment.basis.sales)}</p>
          {assessment.basis.ranges.map((range) => (
            <p key={range.yearId}>
              {formatPeriod(range.startDate, range.endDate)} ·{" "}
              {range.preBookSales === undefined ? "帳簿" : "導入前の期の入力"}
            </p>
          ))}
          {assessment.basis.months !== 12 ? (
            <p>
              {assessment.basis.months} か月分 · 年換算 {amount(assessment.basis.annualized)}
            </p>
          ) : null}
        </div>
      ) : (
        <p>基準期間なし</p>
      )}
      {assessment.missingSpecific ? null : assessment.specific ? (
        <div>
          <p>
            特定期間 · {amount(assessment.specific.sales)} ·{" "}
            {assessment.specific.range.preBookSales === undefined ? "帳簿" : "導入前の期の入力"}
          </p>
          {assessment.specific.payroll !== null && assessment.specific.payroll !== undefined && (
            <p>給与支払額 · {amount(assessment.specific.payroll)}</p>
          )}
          <p>
            {formatPeriod(assessment.specific.range.startDate, assessment.specific.range.endDate)}
          </p>
        </div>
      ) : (
        <p>特定期間なし</p>
      )}
      <p>インボイス登録 · {assessment.registered ? "適用あり" : "適用なし"}</p>
      <FormField label="この期のインボイス登録" htmlFor={key}>
        <Select
          id={key}
          className="max-w-full"
          value={stored}
          disabled={pending}
          onChange={(event) => {
            const value = event.currentTarget.value as typeof stored;
            startTransition(async () => {
              const result = await saveFiscalYearInvoiceRegistrationAction(year.id, value);
              if (result.ok) toast("登録状況を更新しました");
              else toast(result.error, { tone: "error" });
            });
          }}
        >
          <option value="company">事業所の設定を使う</option>
          <option value="registered">適用あり</option>
          <option value="unregistered">適用なし</option>
        </Select>
      </FormField>
    </section>
  );
}

function missingAssessment(assessment: ConsumptionTaxAssessment) {
  return assessment.missingCapital ? (
    <>
      資本金の開始仕訳がまだ無いため、判定できません{" "}
      <Link className="underline" href="/setup?step=opening">
        資本金の開始仕訳を登録
      </Link>
    </>
  ) : (
    <>
      第 {assessment.missingBefore}{" "}
      期より前の売上が帳簿に無いため、判定できません。前の期の申告書で確かめてください{" "}
      <Link className="underline" href="/settings/fiscal-years/pre-book">
        導入前の期を入力
      </Link>
    </>
  );
}

function FiscalYearRow({
  year,
  first,
  founding,
  closeOptions,
  canEditPeriod,
  canManage,
  assessment,
  today,
}: {
  year: FiscalYearSettings;
  first: boolean;
  founding: boolean;
  today: CalendarDate;
  assessment?: ConsumptionTaxAssessment;
  closeOptions: readonly CalendarDate[];
  canEditPeriod: boolean;
  canManage: boolean;
}) {
  const [values, setValues] = useState<TaxValues>({
    consumptionTax: year.consumptionTax,
    accountingMethod: year.accountingMethod,
  });
  const [asking, setAsking] = useState<TaxValues | null>(null);
  const [status, setStatus] = useState<SaveState>({ state: "idle" });
  const [pending, startTransition] = useTransition();
  const [editingPeriod, setEditingPeriod] = useState(false);
  const closed = year.status === "closed";
  const taxSelectId = `tax-year-${year.id}`;

  function save(next: TaxValues) {
    const previous = values;
    setValues(next);
    setAsking(null);
    startTransition(async () => {
      const result = await updateFiscalYearAction(year.id, next);
      if (result.ok) {
        setStatus({ state: "saved" });
      } else {
        setValues(previous);
        setStatus({ state: "error", message: result.error });
      }
    });
  }

  /** Changing the tax of a year with entries is confirmed first (10 §4.2). */
  function request(next: TaxValues) {
    if (year.entryCount > 0) setAsking(next);
    else save(next);
  }

  return (
    <TableRow {...COLUMNS}>
      <div role="cell" data-sm="full" className="min-w-0">
        <span className="font-bold">第 {year.no} 期</span>
        <span className="num block text-xs text-muted">
          {formatPeriod(year.startDate, year.endDate)}
        </span>
        {first && (
          <Link
            className="mt-2 block text-sm font-bold underline underline-offset-4"
            href="/imports/journal"
          >
            仕訳の引き継ぎ
          </Link>
        )}
        {first && !founding && (
          <Link
            className="mt-2 block text-sm font-bold underline underline-offset-4"
            href="/settings/fiscal-years/opening"
          >
            開始残高
          </Link>
        )}
        {first && !founding && (
          <Link
            className="mt-2 block text-sm font-bold underline underline-offset-4"
            href="/settings/fiscal-years/carried-trades"
          >
            売掛金・買掛金の引き継ぎ
          </Link>
        )}
        {first && !founding && (
          <Link
            className="mt-2 block text-sm font-bold underline underline-offset-4"
            href="/settings/fiscal-years/pre-book"
          >
            導入前の期
          </Link>
        )}
        {canManage ? (
          <details className="mt-2 text-sm">
            <summary className="cursor-pointer text-xs text-muted">会計期間の設定</summary>
            <div className="mt-2 grid gap-2">
              <FormField label="経理方式" htmlFor={`${taxSelectId}-accounting`}>
                <Select
                  id={`${taxSelectId}-accounting`}
                  aria-label={`第 ${year.no} 期の経理方式`}
                  value={values.accountingMethod}
                  disabled={closed || pending || values.consumptionTax === "exempt"}
                  onChange={(event) =>
                    request({
                      ...values,
                      accountingMethod: event.currentTarget.value as AccountingMethod,
                    })
                  }
                >
                  {ACCOUNTING_METHODS.map((method) => (
                    <option key={method} value={method}>
                      {ACCOUNTING_METHOD_LABELS[method]}
                    </option>
                  ))}
                </Select>
              </FormField>
              <PeriodLock year={year} options={closeOptions} />
              {canEditPeriod ? (
                <div>
                  <Button size="sm" variant="ghost" onClick={() => setEditingPeriod(true)}>
                    期間を編集
                  </Button>
                  {editingPeriod ? (
                    <FiscalYearPeriodSheet
                      year={year}
                      founding={founding}
                      editableStart={first && !founding && year.entryCount === 0}
                      onClose={() => setEditingPeriod(false)}
                    />
                  ) : null}
                </div>
              ) : null}
            </div>
          </details>
        ) : null}
      </div>
      <Td className="text-muted">
        {year.status === "open" && year.startDate > today
          ? "開始前"
          : FISCAL_YEAR_STATUS_LABELS[year.status]}
      </Td>
      <Td>
        {canManage ? (
          <select
            id={taxSelectId}
            aria-label={`第 ${year.no} 期の消費税の区分`}
            className="cell-input"
            value={values.consumptionTax}
            disabled={closed || pending}
            onChange={(event) =>
              request(nextValues(values, event.currentTarget.value as ConsumptionTaxMethod))
            }
          >
            {CONSUMPTION_TAX_METHODS.map((method) => (
              <option key={method} value={method}>
                {CONSUMPTION_TAX_METHOD_LABELS[method]}
              </option>
            ))}
          </select>
        ) : (
          CONSUMPTION_TAX_METHOD_LABELS[year.consumptionTax]
        )}
        {assessment ? (
          <span className="mt-1 block text-xs text-muted">
            {assessment.taxable === null
              ? missingAssessment(assessment)
              : `判定 · ${assessment.taxable ? "課税" : "免税"}（概算）`}
          </span>
        ) : null}
        <SaveStatus asCell={false} status={pending ? { state: "saving" } : status} />
      </Td>
      <ConfirmDialog
        open={asking !== null}
        title={`第 ${year.no} 期の消費税の区分を変えます`}
        confirmLabel="保存"
        onCancel={() => setAsking(null)}
        onConfirm={() => {
          if (asking) save(asking);
        }}
      >
        {asking ? (
          <>
            <p>
              第 {year.no} 期には仕訳が <span className="num font-bold">{year.entryCount} 件</span>
              あります。
            </p>
            <p className="mt-2">
              {CONSUMPTION_TAX_METHOD_LABELS[values.consumptionTax]}・
              {ACCOUNTING_METHOD_LABELS[values.accountingMethod]} →{" "}
              <span className="font-bold">
                {CONSUMPTION_TAX_METHOD_LABELS[asking.consumptionTax]}・
                {ACCOUNTING_METHOD_LABELS[asking.accountingMethod]}
              </span>
            </p>
            <p className="mt-2 text-[13px] text-muted">
              登録済みの仕訳の金額は変わりません。税抜経理の仮受・仮払の行は、これから登録する仕訳に付きます。
            </p>
          </>
        ) : null}
      </ConfirmDialog>
    </TableRow>
  );
}

function NextFiscalYearSheet({
  open,
  onClose,
  next,
  lastNo,
  lastTax,
  fiscalYearEndMonth,
}: {
  open: boolean;
  onClose: () => void;
  next: FiscalYearPeriod;
  lastNo: number;
  lastTax: TaxValues;
  fiscalYearEndMonth: number;
}) {
  const id = useId();
  const toast = useToast();
  const [endDate, setEndDate] = useState<string>(next.endDate);
  const [values, setValues] = useState<TaxValues>(lastTax);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<ActionError | null>(null);
  const [pending, startTransition] = useTransition();

  function create() {
    startTransition(async () => {
      const result = await createNextFiscalYearAction({ endDate, ...values });
      if (result.ok) {
        setConfirming(false);
        setError(null);
        onClose();
        toast(`第 ${lastNo + 1} 期を作りました`);
      } else {
        setError(result);
        setConfirming(false);
      }
    });
  }

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={`第 ${lastNo + 1} 期を作る`}
      description="直前の期の翌日から始まります"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            キャンセル
          </Button>
          <Button variant="primary" onClick={() => setConfirming(true)} disabled={!endDate}>
            作成
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div>
          <p className="text-[12px] font-bold text-muted">開始日</p>
          <p className="num mt-1 font-bold">{formatDate(next.startDate)}</p>
        </div>
        <FormField
          label="終了日"
          htmlFor={`${id}-end`}
          help={`12 か月後の決算月（${fiscalYearEndMonth} 月）の末日を提案しています`}
          error={error?.fieldErrors.endDate}
        >
          <Input
            id={`${id}-end`}
            type="date"
            value={endDate}
            min={next.startDate}
            onChange={(event) => setEndDate(event.currentTarget.value)}
          />
        </FormField>
        <FormField label="消費税の区分" htmlFor={`${id}-tax`}>
          <Select
            id={`${id}-tax`}
            value={values.consumptionTax}
            onChange={(event) =>
              setValues(nextValues(values, event.currentTarget.value as ConsumptionTaxMethod))
            }
          >
            {CONSUMPTION_TAX_METHODS.map((method) => (
              <option key={method} value={method}>
                {CONSUMPTION_TAX_METHOD_LABELS[method]}
              </option>
            ))}
          </Select>
        </FormField>
        <FormField
          label="経理方式"
          htmlFor={`${id}-method`}
          help={
            values.consumptionTax === "exempt" ? "免税の期は税込経理に決まっています" : undefined
          }
        >
          <Select
            id={`${id}-method`}
            value={values.accountingMethod}
            disabled={values.consumptionTax === "exempt"}
            onChange={(event) =>
              setValues({
                ...values,
                accountingMethod: event.currentTarget.value as AccountingMethod,
              })
            }
          >
            {ACCOUNTING_METHODS.map((method) => (
              <option key={method} value={method}>
                {ACCOUNTING_METHOD_LABELS[method]}
              </option>
            ))}
          </Select>
        </FormField>
        {error && !error.fieldErrors.endDate ? (
          <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-[13px] text-danger">
            {error.error}
          </p>
        ) : null}
      </div>
      <ConfirmDialog
        open={confirming}
        title={`第 ${lastNo + 1} 期を作ります`}
        confirmLabel="作成"
        pending={pending}
        onCancel={() => setConfirming(false)}
        onConfirm={create}
      >
        <p className="num font-bold">{formatPeriod(next.startDate, endDate)}</p>
        <p className="mt-1 text-muted">
          {CONSUMPTION_TAX_METHOD_LABELS[values.consumptionTax]} ·{" "}
          {ACCOUNTING_METHOD_LABELS[values.accountingMethod]}
        </p>
        <p className="mt-3 text-[13px] text-muted">
          最後の期が進行中で月次の締めがない間は、期間を編集できます。
        </p>
      </ConfirmDialog>
    </Sheet>
  );
}

export function FiscalYearsTable({
  fiscalYears,
  founding,
  nextAssessment,
  next,
  fiscalYearEndMonth,
  closeOptions,
  assessments,
  today,
  canManage,
  openNext,
}: {
  today: CalendarDate;
  canManage: boolean;
  openNext: boolean;
  fiscalYears: FiscalYearSettings[];
  founding: boolean;
  nextAssessment: ConsumptionTaxAssessment | null;
  next: FiscalYearPeriod | null;
  assessments: Readonly<Record<string, ConsumptionTaxAssessment>>;

  fiscalYearEndMonth: number | null;
  /** The month ends each year can be closed through, by fiscal year id (`listCloseOptions`). */
  closeOptions: Readonly<Record<string, readonly CalendarDate[]>>;
}) {
  const nextTaxable = nextAssessment?.taxable ?? null;
  const [creating, setCreating] = useState(openNext);
  const last = fiscalYears[fiscalYears.length - 1];
  const years = [...fiscalYears].reverse();
  const assessedYears = years.flatMap((year) => {
    const assessment = assessments[year.id];
    return assessment ? [{ year, assessment }] : [];
  });
  const mismatches = assessedYears.filter(
    ({ year, assessment }) =>
      year.status !== "closed" && assessment.taxable === (year.consumptionTax === "exempt"),
  );
  return (
    <>
      {canManage
        ? mismatches.map(({ year, assessment }) => (
            <p key={year.id} className="mb-3 text-sm">
              第 {year.no} 期 · 概算判定 {assessment.taxable ? "課税" : "免税"} · 設定
              {CONSUMPTION_TAX_METHOD_LABELS[year.consumptionTax]}{" "}
              <button
                type="button"
                className="underline underline-offset-2"
                onClick={() => document.getElementById(`tax-year-${year.id}`)?.focus()}
              >
                消費税の区分を変える
              </button>
            </p>
          ))
        : null}
      <Table label="会計期間">
        <TableHead {...COLUMNS}>
          <Th>期</Th>
          <Th>状態</Th>
          <Th>消費税の区分</Th>
        </TableHead>
        {years.map((year) => (
          <FiscalYearRow
            key={year.id}
            year={year}
            first={year.id === fiscalYears[0]?.id}
            founding={founding && year.id === fiscalYears[0]?.id}
            today={today}
            assessment={assessments[year.id]}
            closeOptions={closeOptions[year.id] ?? []}
            canManage={canManage}
            canEditPeriod={
              year.id === last?.id && year.status === "open" && year.lockedThrough === null
            }
          />
        ))}
      </Table>
      {assessedYears.length ? (
        <details className="mt-4 rounded-card border border-border bg-surface p-3">
          <summary className="cursor-pointer text-sm font-semibold">判定の根拠</summary>
          {assessedYears.map(({ year, assessment }) => (
            <TaxAssessmentDetails key={year.id} year={year} assessment={assessment} />
          ))}
        </details>
      ) : null}

      {canManage && next && last && fiscalYearEndMonth !== null ? (
        <div id="create-next-year" className="mt-4">
          {nextAssessment?.taxable === null && (
            <p className="mb-2 text-sm text-muted">{missingAssessment(nextAssessment)}</p>
          )}
          <Button onClick={() => setCreating(true)}>次の期を作る</Button>
          <NextFiscalYearSheet
            key={last.id}
            open={creating}
            onClose={() => setCreating(false)}
            next={next}
            lastNo={last.no}
            lastTax={nextValues(
              { consumptionTax: last.consumptionTax, accountingMethod: last.accountingMethod },
              nextTaxable === null
                ? last.consumptionTax
                : nextTaxable
                  ? last.consumptionTax === "exempt"
                    ? "general"
                    : last.consumptionTax
                  : "exempt",
            )}
            fiscalYearEndMonth={fiscalYearEndMonth}
          />
        </div>
      ) : null}
    </>
  );
}
