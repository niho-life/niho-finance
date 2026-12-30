"use client";
import { useId } from "react";
import { Editor } from "@/app/(app)/leave/editor";
import { useSave } from "@/components/attendance/use-save";
import { Button } from "@/components/ui/button";
import { FormField, Input } from "@/components/ui/form";
import { cancelLeave, requestCancellation } from "../actions";

export function Cancel({
  id,
  revision,
  own,
  company,
  period,
  label,
}: {
  id: string;
  revision: number;
  own: boolean;
  company: boolean;
  period: string;
  label: string;
}) {
  const reason = useId();
  const { pending, save, error } = useSave();
  return (
    <div className="flex flex-wrap gap-3">
      {own && (
        <Button
          className="min-h-11"
          disabled={pending}
          onClick={() => save(() => requestCancellation(id, revision))}
        >
          取り消しを申請
        </Button>
      )}
      {company && (
        <Editor
          label={label}
          submit="取り消す"
          description={period}
          onSave={(form) => cancelLeave(id, revision, form)}
        >
          <FormField label="取消理由" htmlFor={reason} required>
            <Input id={reason} name="reason" required maxLength={500} />
          </FormField>
        </Editor>
      )}
      {error && (
        <p className="text-sm text-danger" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
