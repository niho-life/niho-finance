"use client";
import type { InvoiceFormOptions } from "@niho-finance/db";
import { FormField, Select } from "@/components/ui/form";
import { accountLabel } from "../../entries/_components/form-kit";
export * from "@/components/invoice-lines";
export function RevenueFieldset({
  idPrefix,
  options,
  showSegments,
  revenueAccountId,
  segmentId,
  onAccountChange,
  onSegmentChange,
  fieldError,
}: {
  idPrefix: string;
  options: InvoiceFormOptions;
  showSegments: boolean;
  revenueAccountId: string;
  segmentId: string;
  onAccountChange: (revenueAccountId: string) => void;
  onSegmentChange: (segmentId: string) => void;
  fieldError: (field: string) => string | undefined;
}) {
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-2 text-[15px] font-extrabold">会計</legend>
      <div className="grid gap-4 md:grid-cols-2 lg:max-w-[720px]">
        <FormField
          label="売上の科目"
          htmlFor={`${idPrefix}-account`}
          error={fieldError("revenueAccountId")}
        >
          <Select
            id={`${idPrefix}-account`}
            value={revenueAccountId}
            aria-invalid={fieldError("revenueAccountId") ? true : undefined}
            onChange={(event) => onAccountChange(event.currentTarget.value)}
          >
            {options.revenueAccounts.map((account) => (
              <option key={account.id} value={account.id}>
                {accountLabel(account, options.revenueAccounts)}
              </option>
            ))}
          </Select>
        </FormField>
        {showSegments ? (
          <FormField
            label="セグメント"
            htmlFor={`${idPrefix}-segment`}
            error={fieldError("segmentId")}
          >
            <Select
              id={`${idPrefix}-segment`}
              value={segmentId}
              aria-invalid={fieldError("segmentId") ? true : undefined}
              onChange={(event) => onSegmentChange(event.currentTarget.value)}
            >
              {options.segments.map((segment) => (
                <option key={segment.id} value={segment.id}>
                  {segment.isActive ? segment.name : `${segment.name}（無効）`}
                </option>
              ))}
            </Select>
          </FormField>
        ) : null}
      </div>
    </fieldset>
  );
}
