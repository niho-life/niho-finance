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
import { describedBy, FormField, Input, Select } from "@/components/ui/form";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { formatDate, formatPeriod } from "@/lib/format";
import { previewFiscalYearPeriodAction, updateFiscalYearPeriodAction } from "../actions";

export function FiscalYearPeriodSheet({
  year,
  founding,
  editableStart,
  onClose,
}: {
  year: FiscalYearSettings;
  founding: boolean;
  editableStart: boolean;
  onClose: () => void;
}) {
  const id = useId();
  const toast = useToast();
  const [no, setNo] = useState(String(year.no));
  const [startDate, setStartDate] = useState<string>(year.startDate);
  const [endDate, setEndDate] = useState<string>(year.endDate);
  const [preview, setPreview] = useState<FiscalYearPeriodPreview | null>(null);
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();
  const validStart = isCalendarDate(startDate) ? startDate : year.startDate;
  const start = dateParts(validStart);
  const month = isCalendarDate(endDate) ? dateParts(endDate).month : dateParts(year.endDate).month;
  const changed =
    Number(no) !== year.no || startDate !== year.startDate || endDate !== year.endDate;
  const values = founding
    ? { foundedOn: startDate, endDate }
    : editableStart
      ? { no: Number(no), startDate, endDate }
      : { endDate };

  function change(set: (date: string) => void, next: string) {
    set(next);
    setPreview(null);
    setError("");
  }

  function showPreview() {
    setError("");
    startTransition(async () => {
      const result = await previewFiscalYearPeriodAction(year.id, values);
      if (result.ok) setPreview(result.data);
      else setError(result.error);
    });
  }

  function save() {
    if (!preview || preview.blockedReason) return;
    if (
      (preview.no ?? year.no) !== Number(no) ||
      preview.startDate !== startDate ||
      preview.endDate !== endDate
    )
      return;
    setError("");
    startTransition(async () => {
      const result = await updateFiscalYearPeriodAction(year.id, values);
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
              disabled={
                pending ||
                !changed ||
                (editableStart &&
                  (!Number.isInteger(Number(no)) || Number(no) < 2 || Number(no) > 200)) ||
                !isCalendarDate(startDate) ||
                !isCalendarDate(endDate)
              }
              onClick={showPreview}
            >
              変更を確認
            </Button>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {editableStart && (
          <FormField label="期の番号" htmlFor={id + "-no"}>
            <Input
              id={id + "-no"}
              value={no}
              type="number"
              min={2}
              max={200}
              disabled={pending}
              onChange={(event) => change(setNo, event.currentTarget.value)}
            />
          </FormField>
        )}
        {founding || editableStart ? (
          <FormField
            label={founding ? "設立日" : "開始日"}
            htmlFor={`${id}-founded`}
            help={founding ? "第 1 期の開始日" : undefined}
          >
            <Input
              id={`${id}-founded`}
              type="date"
              value={startDate}
              max={endDate}
              disabled={pending}
              onChange={(event) => change(setStartDate, event.currentTarget.value)}
              {...describedBy(`${id}-founded`, { help: founding })}
            />
          </FormField>
        ) : null}
        <FormField label="決算月" htmlFor={`${id}-month`}>
          <Select
            id={`${id}-month`}
            value={month}
            disabled={pending}
            onChange={(event) => {
              const nextMonth = Number(event.currentTarget.value);
              const nextYear = start.year + (nextMonth < start.month ? 1 : 0);
              change(setEndDate, lastDayOfMonth(nextYear, nextMonth));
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
            min={validStart}
            max={maxFiscalYearEndDate(validStart)}
            disabled={pending}
            onChange={(event) => change(setEndDate, event.currentTarget.value)}
          />
        </FormField>
        {preview ? (
          <div className="border-t border-border pt-4 text-[14px]" aria-live="polite">
            <p className="font-bold">変更内容</p>
            <p className="mt-2">
              <span className="inline-block">
                {formatPeriod(preview.currentStartDate, preview.currentEndDate)} →
              </span>{" "}
              <span className="inline-block">
                {formatPeriod(preview.startDate, preview.endDate)}
              </span>
            </p>
            {preview.no !== preview.currentNo && (
              <p>
                第 {preview.currentNo} 期 → 第 {preview.no} 期
              </p>
            )}
            {preview.startDate !== preview.currentStartDate ? (
              <p>
                {founding ? "設立日" : "開始日"} {formatDate(preview.currentStartDate)} →{" "}
                {formatDate(preview.startDate)}
              </p>
            ) : null}
            {preview.endMonth !== preview.currentEndMonth ? (
              <p>
                決算月 {preview.currentEndMonth} 月 → {preview.endMonth} 月
              </p>
            ) : null}
            <p className="mt-2 text-muted">
              変更範囲の仕訳：{preview.affectedEntries.toLocaleString("ja-JP")}{" "}
              件。仕訳は変更しません。
            </p>
            {preview.blockedReason ? (
              <p role="alert" className="mt-2 font-bold text-danger">
                {preview.blockedReason}
              </p>
            ) : (
              <p className="text-muted">未完了の期限は、変更後の期間に合わせて更新します。</p>
            )}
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
