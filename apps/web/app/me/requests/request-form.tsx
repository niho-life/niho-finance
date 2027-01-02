"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import type { WorkflowFormInput } from "@niho-finance/db/workflow-rules";
import { Button } from "@/components/ui/button";
import { FormField, Input } from "@/components/ui/form";
import { useToast } from "@/components/ui/toast";
import { formLevelErrors, type ActionError } from "@/lib/action-types";
import { previewRouteAction, saveRequestAction } from "./actions";
import { RequestFields, type RequestValues } from "./fields";
import { RoutePreview, type Route } from "./route-preview";

export function RequestForm({
  form,
  request,
  initial,
  route: firstRoute,
}: {
  form: WorkflowFormInput & { id: string };
  /** The draft or the returned request being edited. */
  request?: { id: string; revision: number; attachments: readonly { id: string; name: string }[] };
  initial?: { title: string; values: RequestValues };
  route: Route;
}) {
  const prefix = useId();
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [error, setError] = useState<ActionError | null>(null);
  const [route, setRoute] = useState(firstRoute);
  const [removed, setRemoved] = useState<readonly string[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const asked = useRef(0);
  const conditional = form.steps.some((step) => step.minAmount !== null);
  useEffect(() => () => clearTimeout(timer.current), []);

  function changeAmount(amount: string) {
    if (!conditional) return;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const turn = ++asked.current;
      void previewRouteAction(form.id, amount).then((result) => {
        // A later amount may have been answered first; an unfinished one keeps the last route.
        if (turn === asked.current && result.ok) setRoute(result.data);
      });
    }, 300);
  }

  const shown = new Set(["title", "attachments", ...form.fields.map(({ key }) => `field:${key}`)]);
  const errors = error?.fieldErrors ?? {};
  const kept = request?.attachments.filter(({ id }) => !removed.includes(id)) ?? [];

  return (
    <form
      className="grid max-w-xl gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        const submit = event.nativeEvent.submitter?.getAttribute("value") === "submit";
        const data = new FormData(event.currentTarget);
        start(async () => {
          setError(null);
          const result = await saveRequestAction(
            request?.id ?? null,
            request?.revision,
            submit,
            data,
          );
          if (!result.ok) {
            setError(result);
            return;
          }
          toast(
            result.data.status === "approved"
              ? "承認済みになりました"
              : submit
                ? "申請しました"
                : "下書きを保存しました",
          );
          router.push(`/me/requests/${result.data.id}`);
          router.refresh();
        });
      }}
    >
      <input type="hidden" name="formId" value={form.id} />
      {removed.map((id) => (
        <input key={id} type="hidden" name="removeAttachment" value={id} />
      ))}
      <FormField label="件名" htmlFor={`${prefix}-title`} error={errors.title}>
        <Input
          id={`${prefix}-title`}
          name="title"
          defaultValue={initial?.title}
          placeholder={form.name}
          maxLength={80}
          className="max-md:min-h-11"
        />
      </FormField>
      <RequestFields
        prefix={prefix}
        fields={form.fields}
        errors={errors}
        onAmount={changeAmount}
        {...(initial ? { values: initial.values } : {})}
      />
      {/* A form that stopped taking files still lets the earlier ones be taken off. */}
      {form.attachment !== "none" || kept.length ? (
        <FormField
          label="添付"
          htmlFor={`${prefix}-attachments`}
          {...(form.attachment === "none" ? {} : { help: "PDF・PNG・JPEG、1 件 3 MB・5 件まで" })}
          error={errors.attachments}
          required={form.attachment === "required"}
        >
          {kept.length ? (
            <ul className="divide-y divide-border border-y border-border">
              {kept.map(({ id, name }) => (
                <li key={id} className="flex items-center justify-between gap-3 py-1 text-sm">
                  <span className="min-w-0 break-all">{name}</span>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="max-md:min-h-11"
                    aria-label={`${name}を外す`}
                    onClick={() => setRemoved((ids) => [...ids, id])}
                  >
                    外す
                  </Button>
                </li>
              ))}
            </ul>
          ) : null}
          {form.attachment === "none" ? null : (
            <Input
              id={`${prefix}-attachments`}
              name="attachments"
              type="file"
              multiple
              accept="application/pdf,image/png,image/jpeg"
              required={form.attachment === "required" && !kept.length}
            />
          )}
        </FormField>
      ) : null}
      <RoutePreview route={route} />
      {formLevelErrors(error, (field) => shown.has(field)).map((message) => (
        <p key={message} role="alert" className="text-sm font-bold text-danger">
          {message}
        </p>
      ))}
      <div className="flex flex-wrap gap-2">
        {/* A draft may be incomplete; only 申請する checks the required fields. */}
        <Button type="submit" formNoValidate disabled={pending} className="max-md:min-h-11">
          下書きに保存
        </Button>
        <Button
          type="submit"
          value="submit"
          variant="primary"
          disabled={pending || "error" in route}
          className="max-md:min-h-11"
        >
          申請する
        </Button>
      </div>
    </form>
  );
}
