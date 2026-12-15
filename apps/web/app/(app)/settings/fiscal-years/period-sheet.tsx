"use client";

import type { FiscalYearPeriodPreview, FiscalYearSettings } from "@niho-finance/db";
import {
  dateParts,
  isCalendarDate,
  lastDayOfMonth,
  maxFiscalYearEndDate,
} from "@niho-finance/ledger";
import { useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { FormField, Input, Select } from "@/components/ui/form";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { formatPeriod } from "@/lib/format";
import { previewFiscalYearPeriodAction, updateFiscalYearPeriodAction } from "../actions";

export function FiscalYearPeriodSheet({
  year,
  onClose,
}: {
  year: FiscalYearSettings;
  onClose: () => void;
}) {
  const id = useId();
  const toast = useToast();
  const [endDate, setEndDate] = useState<string>(year.endDate);
  const [preview, setPreview] = useState<FiscalYearPeriodPreview | null>(null);
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();
  const start = dateParts(year.startDate);
  const month = isCalendarDate(endDate) ? dateParts(endDate).month : dateParts(year.endDate).month;
  const changed = endDate !== year.endDate;

  function changeDate(next: string) {
    setEndDate(next);
    setPreview(null);
    setError("");
  }

  function showPreview() {
    setError("");
    startTransition(async () => {
      const result = await previewFiscalYearPeriodAction(year.id, endDate);
      if (result.ok) setPreview(result.data);
      else setError(result.error);
    });
  }

  function save() {
    if (!preview || preview.blockedReason || preview.endDate !== endDate) return;
    setError("");
    startTransition(async () => {
      const result = await updateFiscalYearPeriodAction(year.id, endDate);
      if (!result.ok) {
        setError(result.error);
        setPreview(null);
        return;
      }
      toast(`第 ${year.no} 期の期間を変更しました`);
      onClose();
    });
  }

  return (
    <Sheet
      open
      onClose={onClose}
      title={`第 ${year.no} 期の期間を編集`}
      description={formatPeriod(year.startDate, year.endDate)}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            キャンセル
          </Button>
          {preview && !preview.blockedReason ? (
            <Button variant="primary" disabled={pending} onClick={save}>
              変更を保存
            </Button>
          ) : (
            <Button
              variant="primary"
              disabled={pending || !changed || !isCalendarDate(endDate)}
              onClick={showPreview}
            >
              変更を確認
            </Button>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <FormField label="決算月" htmlFor={`${id}-month`}>
          <Select
            id={`${id}-month`}
            value={month}
            disabled={pending}
            onChange={(event) => {
              const nextMonth = Number(event.currentTarget.value);
              const nextYear = start.year + (nextMonth < start.month ? 1 : 0);
              changeDate(lastDayOfMonth(nextYear, nextMonth));
            }}
          >
            {Array.from({ length: 12 }, (_, index) => index + 1).map((item) => (
              <option key={item} value={item}>
                {item} 月
              </option>
            ))}
          </Select>
        </FormField>
        <FormField label="終了日" htmlFor={`${id}-end`}>
          <Input
            id={`${id}-end`}
            type="date"
            value={endDate}
            min={year.startDate}
            max={maxFiscalYearEndDate(year.startDate)}
            disabled={pending}
            onChange={(event) => changeDate(event.currentTarget.value)}
          />
        </FormField>
        {preview ? (
          <div className="border-t border-border pt-4 text-[14px]" aria-live="polite">
            <p className="font-bold">変更内容</p>
            <p className="mt-2">
              {formatPeriod(preview.startDate, preview.currentEndDate)} →{" "}
              {formatPeriod(preview.startDate, preview.endDate)}
            </p>
            <p>
              決算月 {preview.currentEndMonth} 月 → {preview.endMonth} 月
            </p>
            <p className="mt-2 text-muted">
              変更範囲の仕訳：{preview.affectedEntries.toLocaleString("ja-JP")}{" "}
              件。仕訳は変更しません。
            </p>
            {preview.blockedReason ? (
              <p role="alert" className="mt-2 font-bold text-danger">
                {preview.blockedReason}
              </p>
            ) : null}
          </div>
        ) : null}
        {error ? (
          <p role="alert" className="text-[13px] text-danger">
            {error}
          </p>
        ) : null}
      </div>
    </Sheet>
  );
}
