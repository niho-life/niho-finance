"use client";

import type { CloseRange, MonthlyCloseAvailability } from "@niho-finance/db";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { formatDate } from "@/lib/format";
import {
  closeMonthlyPeriodAction,
  previewMonthlyCloseAction,
  type MonthlyCloseDialogPreview,
} from "../actions";

function monthsLabel(range: CloseRange | null, fallback: string): string {
  if (!range) return fallback;
  const fromYear = Number(range.from.slice(0, 4));
  const fromMonth = Number(range.from.slice(5, 7));
  const toYear = Number(range.to.slice(0, 4));
  const toMonth = Number(range.to.slice(5, 7));
  const values: { year: number; month: number }[] = [];
  let year = fromYear;
  let month = fromMonth;
  while (year < toYear || (year === toYear && month <= toMonth)) {
    values.push({ year, month });
    month += 1;
    if (month > 12) {
      year += 1;
      month = 1;
    }
  }
  const sameYear = values.every((value) => value.year === values[0]?.year);
  return values
    .map((value) => (sameYear ? `${value.month}月` : `${value.year}年${value.month}月`))
    .join("・");
}

export function MonthlyCloseButton({
  month,
  availability,
}: {
  month: string;
  availability: MonthlyCloseAvailability;
}) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<MonthlyCloseDialogPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, startLoading] = useTransition();
  const [saving, startSaving] = useTransition();
  const targetMonth = Number(month.slice(5, 7));
  const fallbackLabel = `${targetMonth}月`;

  function showPreview() {
    setOpen(true);
    setPreview(null);
    setError(null);
    startLoading(async () => {
      const result = await previewMonthlyCloseAction(month);
      if (!result.ok) setError(result.error);
      else setPreview(result.data);
    });
  }

  function closeMonth() {
    startSaving(async () => {
      const result = await closeMonthlyPeriodAction(month);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      const label = monthsLabel(preview?.range ?? null, fallbackLabel);
      setOpen(false);
      setError(null);
      toast(`${label}を締めました`);
      router.replace(`/closing?tab=review&month=${month}`);
      router.refresh();
    });
  }

  if (availability.state === "closed") {
    return (
      <span role="status" className="text-[13px] font-bold text-muted">
        締め済み
      </span>
    );
  }
  if (availability.state === "unavailable") {
    return <span className="text-[13px] text-muted">{availability.reason}</span>;
  }

  const months = monthsLabel(preview?.range ?? null, fallbackLabel);
  const blocked = (preview?.waitingExpenses ?? 0) > 0;
  return (
    <>
      <Button
        size="sm"
        variant={availability.ended ? "primary" : "secondary"}
        onClick={showPreview}
      >
        {fallbackLabel}を締める
      </Button>
      <ConfirmDialog
        open={open}
        title={`${months}を締めます`}
        confirmLabel="締める"
        pending={loading || saving}
        confirmDisabled={loading || !preview?.range || blocked || Boolean(error)}
        error={error}
        onCancel={() => {
          setOpen(false);
          setError(null);
        }}
        onConfirm={closeMonth}
      >
        {loading ? (
          <p role="status">締める内容を確認しています。</p>
        ) : preview ? (
          <div className="space-y-2">
            {!preview.ended && <p className="text-warn">{targetMonth} 月は終わっていません</p>}
            <p>締め日 {formatDate(preview.target)}</p>
            <p>対象の仕訳 {preview.count.toLocaleString("ja-JP")} 件が読み取り専用になります。</p>
            <p>
              未完了の確認 {preview.pendingChecks.toLocaleString("ja-JP")} 件
              {preview.pendingChecks === 0 ? "です。" : "があります。"}
            </p>
            {blocked ? (
              <div role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-danger">
                <p className="font-bold">
                  明細待ちの経費 {preview.waitingExpenses.toLocaleString("ja-JP")}{" "}
                  件が残っているため締められません。
                </p>
                <Link className="mt-1 inline-block font-bold underline" href="/expenses/waiting">
                  明細待ちの経費を確認
                </Link>
              </div>
            ) : null}
          </div>
        ) : null}
      </ConfirmDialog>
    </>
  );
}
