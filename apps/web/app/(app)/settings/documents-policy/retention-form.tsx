"use client";

import type { listDocumentRetentionYears } from "@niho-finance/db";
import { useFormSubmit } from "@/components/settings/inline";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { formLevelErrors } from "@/lib/action-types";
import { formatDate } from "@/lib/format";
import { saveRetentionYearAction } from "./actions";

export function RetentionForm({
  year,
}: {
  year: Awaited<ReturnType<typeof listDocumentRetentionYears>>[number];
}) {
  const toast = useToast();
  const { onSubmit, pending, error } = useFormSubmit(saveRetentionYearAction, {
    reset: false,
    onSuccess: () => toast("保存期限の設定を保存しました"),
  });
  return (
    <form
      onSubmit={onSubmit}
      className="flex flex-wrap items-end gap-3 border-b border-border py-3"
    >
      <input type="hidden" name="fiscalYearId" value={year.id} />
      <p className="w-full text-[13px] font-bold">
        第 {year.no} 期（{formatDate(year.startDate)} 〜 {formatDate(year.endDate)}）
      </p>
      <label className="flex flex-col gap-1 text-[13px]">
        申告期限
        <input
          name="filingDueDate"
          type="date"
          min={year.endDate}
          defaultValue={year.filingDueDate ?? ""}
          className="control"
        />
      </label>
      <label className="flex flex-col gap-1 text-[13px]">
        欠損金
        <select
          name="taxLoss"
          defaultValue={year.taxLoss === null ? "" : year.taxLoss ? "yes" : "no"}
          className="control"
        >
          <option value="">未確定</option>
          <option value="no">なし（7 年）</option>
          <option value="yes">あり（10 年）</option>
        </select>
      </label>
      <Button type="submit" size="sm" disabled={pending}>
        保存する
      </Button>
      {error ? (
        <p role="alert" className="w-full text-[13px] text-danger">
          {formLevelErrors(error, () => false).join("。")}
        </p>
      ) : null}
    </form>
  );
}
