"use client";

import { BooksLink } from "@/components/app-shell/books-context";
import type { ActionError } from "@/lib/action-types";
import { FormField, Input } from "./form";

export function NumberedEvidenceFields({
  id,
  number,
  reason,
  onChange,
  error,
}: {
  id: string;
  number: string;
  reason: string;
  onChange: (patch: { externalNumber?: string; duplicateReason?: string }) => void;
  error?: ActionError | null;
}) {
  const message = error?.fieldErrors.externalNumber;
  return (
    <div className="grid gap-2">
      <FormField label="先方番号" htmlFor={`${id}-external-number`} error={message}>
        <Input
          id={`${id}-external-number`}
          value={number}
          maxLength={100}
          onChange={(event) => onChange({ externalNumber: event.currentTarget.value })}
        />
      </FormField>
      {error?.relatedEntryId ? (
        <BooksLink
          href={`/entries/${encodeURIComponent(error.relatedEntryId)}`}
          target="_blank"
          className="text-sm font-semibold underline"
        >
          記録済みの取引を開く
        </BooksLink>
      ) : null}
      {error?.relatedEntryId || reason ? (
        <FormField label="別取引として記録する理由" htmlFor={`${id}-duplicate-reason`}>
          <Input
            id={`${id}-duplicate-reason`}
            value={reason}
            maxLength={300}
            onChange={(event) => onChange({ duplicateReason: event.currentTarget.value })}
          />
        </FormField>
      ) : null}
    </div>
  );
}
