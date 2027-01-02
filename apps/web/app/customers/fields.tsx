"use client";
import { useId, useState, type ReactNode } from "react";
import { useFormSubmit, useRowStatus } from "@/components/settings/inline";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { FormField, Input, Select, Textarea } from "@/components/ui/form";
import { AutoSubmitSelect } from "@/components/ui/auto-submit-select";
import { useToast } from "@/components/ui/toast";
import { formLevelErrors, type ActionResult, type FieldErrors } from "@/lib/action-types";
import type { Context, Handler, Stage } from "./data";
import { day, handlerName, MENU_ITEM } from "./view";

export function Revision({ row }: { row: { id: string; revision: number } }) {
  return (
    <>
      <input type="hidden" name="id" value={row.id} />
      <input type="hidden" name="expectedRevision" value={row.revision} />
    </>
  );
}
export function Options({ labels }: { labels: Record<string, string> }) {
  return (
    <>
      {Object.entries(labels).map(([value, label]) => (
        <option key={value} value={value}>
          {label}
        </option>
      ))}
    </>
  );
}
export function HandlerField({
  context,
  current,
  filter,
  optional = false,
}: {
  context: Context;
  current?: Handler | null;
  filter?: string;
  optional?: boolean;
}) {
  const id = useId();
  const Control = filter === undefined ? Select : AutoSubmitSelect;
  return (
    <FormField label="担当" htmlFor={id}>
      <Control
        name="assigneeId"
        id={id}
        defaultValue={filter ?? (current === undefined ? context.userId : (current?.id ?? ""))}
        required={!optional && filter === undefined}
      >
        {(optional || filter !== undefined) && (
          <option value="">{filter === undefined ? "未設定" : "全員"}</option>
        )}
        {context.handlers.map((h) => (
          <option key={h.id} value={h.id}>
            {h.name}
          </option>
        ))}
        {current && !context.handlers.some((h) => h.id === current.id) && (
          <option value={current.id}>{handlerName(current)}</option>
        )}
      </Control>
    </FormField>
  );
}
export function StageOptions({ stages }: { stages: Stage[] }) {
  return (
    <>
      {stages.map((s) => (
        <option key={s.id} value={s.id}>
          {s.name}
        </option>
      ))}
    </>
  );
}
export function ResultFields({
  context,
  kind,
  deal,
}: {
  context: Context;
  kind: string;
  deal?: { closedOn: Date | null; lossReason: string | null; lossNote: string | null };
}) {
  const id = useId();
  return (
    <>
      <FormField label="決まった日" htmlFor={id}>
        <Input
          id={id}
          name="closedOn"
          type="date"
          max={context.today}
          required
          defaultValue={day(deal?.closedOn ?? null) || context.today}
        />
      </FormField>
      {kind === "lost" && (
        <>
          <FormField label="理由" htmlFor={id + "-reason"}>
            <Select id={id + "-reason"} name="lossReason" defaultValue={deal?.lossReason ?? ""}>
              <option value="">未設定</option>
              <Options labels={context.reasons} />
            </Select>
          </FormField>
          <FormField label="補足" htmlFor={id + "-note"}>
            <Textarea
              id={id + "-note"}
              name="lossNote"
              defaultValue={deal?.lossNote ?? ""}
              maxLength={500}
            />
          </FormField>
        </>
      )}
    </>
  );
}
export function CustomerSheet<T>({
  title,
  close,
  save,
  children,
  label = "保存",
  onSuccess,
  wide = false,
  onChange,
  errorFields,
}: {
  title: string;
  close: () => void;
  save: (form: FormData) => Promise<ActionResult<T>>;
  children: ReactNode | ((errors: FieldErrors) => ReactNode);
  errorFields?: string[];
  label?: string;
  onSuccess?: (data: T) => boolean | void;
  wide?: boolean;
  onChange?: () => void;
}) {
  const id = useId();
  const toast = useToast();
  const { onSubmit, error, pending } = useFormSubmit(save, {
    reset: false,
    onSuccess: (data) => {
      if (onSuccess?.(data) === false) return;
      close();
      toast("保存しました");
    },
  });
  return (
    <Sheet
      open
      title={title}
      onClose={() => {
        if (!pending) close();
      }}
      wide={wide}
      footer={
        <Button form={id} type="submit" variant="primary" disabled={pending} className="min-h-11">
          {label}
        </Button>
      }
    >
      <form
        id={id}
        onSubmit={onSubmit}
        onChange={onChange}
        className="grid min-w-0 gap-3 [overflow-wrap:anywhere] [&_input]:min-w-0 [&_input]:max-w-full [&_select]:max-w-full [&_select]:min-w-0 [&_input:not([type=checkbox])]:min-h-11 [&_select]:min-h-11 max-md:[&_button]:min-h-11"
      >
        <fieldset disabled={pending} className="grid min-w-0 gap-3">
          {typeof children === "function" ? children(error?.fieldErrors ?? {}) : children}
        </fieldset>
        {error &&
          (errorFields
            ? formLevelErrors(error, (name) => errorFields.includes(name))
            : [error.error]
          ).map((message) => (
            <p key={message} role="alert" className="text-danger">
              {message}
            </p>
          ))}
      </form>
    </Sheet>
  );
}
export function Remove({
  name,
  row,
  remove,
  customerId,
  children,
  onSuccess,
}: {
  name: string;
  row: { id: string; revision?: number };
  remove: (form: FormData) => Promise<ActionResult<null>>;
  customerId?: string;
  children?: ReactNode;
  onSuccess?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const toast = useToast();
  const { pending, track, status } = useRowStatus();
  return (
    <>
      <Button
        size={name === "顧客" ? "md" : "sm"}
        variant="ghost"
        className={name === "顧客" ? MENU_ITEM : "min-h-11"}
        onClick={() => setOpen(true)}
      >
        {name === "顧客" ? "顧客を削除" : "削除"}
      </Button>
      <ConfirmDialog
        open={open}
        title={name + "を削除"}
        confirmLabel="削除"
        buttonClassName="min-h-11"
        variant="danger"
        onCancel={() => setOpen(false)}
        pending={pending}
        error={status.state === "error" ? status.message : null}
        onConfirm={() => {
          const form = new FormData();
          form.set("id", row.id);
          form.set("expectedRevision", String(row.revision));
          form.set("remove", "yes");
          if (customerId) form.set("customerId", customerId);
          void track(() => remove(form)).then((result) => {
            if (result.ok) {
              setOpen(false);
              toast("削除しました");
              onSuccess?.();
            }
          });
        }}
      >
        {children}
      </ConfirmDialog>
    </>
  );
}
export function Restore({
  row,
  restore,
}: {
  row: { id: string; revision: number };
  restore: (form: FormData) => Promise<ActionResult<null>>;
}) {
  const { onSubmit, error, pending } = useFormSubmit(restore);
  return (
    <form onSubmit={onSubmit}>
      <Revision row={row} />
      <Button type="submit" disabled={pending}>
        戻す
      </Button>
      {error && (
        <p role="alert" className="text-danger">
          {error.error}
        </p>
      )}
    </form>
  );
}
