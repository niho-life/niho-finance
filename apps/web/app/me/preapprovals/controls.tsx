"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { FormField, Input, Select, Textarea } from "@/components/ui/form";
import { useToast } from "@/components/ui/toast";
import { changePreapprovalAction, savePreapprovalAction } from "./actions";

export function PreapprovalForm({
  request,
  today,
}: {
  request?: {
    id: string;
    revision: number;
    title: string;
    purpose: string;
    plannedOn: string;
    estimatedAmount: string;
    method: string;
    memo: string | null;
  };
  today: string;
}) {
  const prefix = useId();
  const [pending, start] = useTransition();
  const [error, setError] = useState("");
  const router = useRouter();
  const toast = useToast();
  return (
    <form
      className="grid max-w-xl gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        const submit = event.nativeEvent.submitter?.getAttribute("value") === "submit";
        const form = new FormData(event.currentTarget);
        start(async () => {
          setError("");
          const result = await savePreapprovalAction(
            request?.id ?? null,
            request?.revision,
            submit,
            form,
          );
          if (!result.ok) {
            setError(Object.values(result.fieldErrors).flat().join(" · ") || result.error);
            return;
          }
          toast(
            result.data.status === "approved"
              ? "承認済みになりました"
              : submit
                ? "申請しました"
                : "下書きを保存しました",
          );
          router.push(`/me/preapprovals/${result.data.id}`);
          router.refresh();
        });
      }}
    >
      <FormField label="件名" htmlFor={`${prefix}-title`} required>
        <Input
          id={`${prefix}-title`}
          name="title"
          defaultValue={request?.title}
          maxLength={80}
          required
        />
      </FormField>
      <FormField label="目的" htmlFor={`${prefix}-purpose`} required>
        <Textarea
          id={`${prefix}-purpose`}
          name="purpose"
          defaultValue={request?.purpose}
          maxLength={500}
          required
        />
      </FormField>
      <FormField label="予定日" htmlFor={`${prefix}-date`} required>
        <Input
          id={`${prefix}-date`}
          name="plannedOn"
          type="date"
          defaultValue={request?.plannedOn ?? today}
          required
        />
      </FormField>
      <FormField label="概算額（円）" htmlFor={`${prefix}-amount`} required>
        <Input
          id={`${prefix}-amount`}
          name="estimatedAmount"
          inputMode="numeric"
          defaultValue={request?.estimatedAmount}
          required
        />
      </FormField>
      <FormField label="支払方法" htmlFor={`${prefix}-method`} required>
        <Select
          id={`${prefix}-method`}
          name="method"
          defaultValue={request?.method ?? "reimbursement"}
        >
          <option value="reimbursement">立替</option>
          <option value="invoice">請求書払い</option>
        </Select>
      </FormField>
      <FormField label="添付" htmlFor={`${prefix}-attachment`} help="PDF・PNG・JPEG、3 MB まで">
        <Input
          id={`${prefix}-attachment`}
          name="attachment"
          type="file"
          accept="application/pdf,image/png,image/jpeg"
        />
      </FormField>
      <FormField label="メモ" htmlFor={`${prefix}-memo`}>
        <Textarea
          id={`${prefix}-memo`}
          name="memo"
          defaultValue={request?.memo ?? ""}
          maxLength={500}
        />
      </FormField>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={pending}>
          下書きに保存
        </Button>
        <Button type="submit" value="submit" variant="primary" disabled={pending}>
          申請する
        </Button>
      </div>
    </form>
  );
}

export function PreapprovalDecision({
  id,
  revision,
  review,
}: {
  id: string;
  revision: number;
  review: boolean;
}) {
  const prefix = useId();
  const [pending, start] = useTransition();
  const [error, setError] = useState("");
  const router = useRouter();
  const toast = useToast();
  return (
    <form
      className="grid max-w-xl gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        const action = event.nativeEvent.submitter?.getAttribute("value");
        if (!action) return;
        const reason = new FormData(event.currentTarget).get("reason");
        start(async () => {
          setError("");
          const result = await changePreapprovalAction(
            id,
            revision,
            action,
            typeof reason === "string" ? reason : "",
          );
          if (!result.ok) {
            setError(Object.values(result.fieldErrors).flat().join(" · ") || result.error);
            return;
          }
          toast(
            result.data === "draft"
              ? "下書きに戻しました"
              : result.data === "approved"
                ? "承認しました"
                : result.data === "returned"
                  ? "差し戻しました"
                  : "却下しました",
          );
          router.refresh();
        });
      }}
    >
      {review ? (
        <FormField label="差戻し・却下の理由" htmlFor={prefix}>
          <Textarea id={prefix} name="reason" maxLength={500} />
        </FormField>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {review ? (
          <>
            <Button type="submit" value="approve" variant="primary" disabled={pending}>
              承認する
            </Button>
            <Button type="submit" value="return" disabled={pending}>
              差し戻す
            </Button>
            <Button type="submit" value="reject" disabled={pending}>
              却下する
            </Button>
          </>
        ) : (
          <Button type="submit" value="withdraw" disabled={pending}>
            申請を取り下げる
          </Button>
        )}
      </div>
    </form>
  );
}
