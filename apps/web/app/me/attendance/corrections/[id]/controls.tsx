"use client";

import { useRouter } from "next/navigation";
import { useId } from "react";
import { fieldText } from "@/components/attendance/time";
import { useSave } from "@/components/attendance/use-save";
import { Button } from "@/components/ui/button";
import { FormField, Textarea } from "@/components/ui/form";
import { reviewCorrectionAction } from "../../actions";

export function Controls({
  id,
  revision,
  review,
  stale,
  fromActions,
  submit = reviewCorrectionAction,
}: {
  id: string;
  revision: number;
  review: boolean;
  stale: boolean;
  fromActions?: boolean;
  submit?: typeof reviewCorrectionAction;
}) {
  const router = useRouter();
  function back() {
    if (fromActions) router.push("/actions?category=payment");
  }
  const reasonId = useId();
  const { pending, save, error } = useSave();
  return (
    <div className="grid max-w-xl gap-3">
      {review ? (
        <>
          {stale && (
            <p role="alert" className="text-sm font-bold">
              申請の後に勤務が変わりました。差し戻して、もう一度申請してもらってください
            </p>
          )}
          <Button
            variant="primary"
            className="min-h-11"
            disabled={pending || stale}
            onClick={() => save(() => submit(id, revision, "approve", ""), back)}
          >
            承認する
          </Button>
          <form
            className="grid gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              const reason = new FormData(event.currentTarget).get("reason");
              save(() => submit(id, revision, "return", fieldText(reason)), back);
            }}
          >
            <FormField htmlFor={reasonId} label="差戻しの理由" required>
              <Textarea id={reasonId} name="reason" required maxLength={500} disabled={pending} />
            </FormField>
            <Button type="submit" className="min-h-11" disabled={pending}>
              差し戻す
            </Button>
          </form>
        </>
      ) : (
        <Button
          className="min-h-11"
          disabled={pending}
          onClick={() => save(() => submit(id, revision, "withdraw", ""))}
        >
          取り下げる
        </Button>
      )}
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
