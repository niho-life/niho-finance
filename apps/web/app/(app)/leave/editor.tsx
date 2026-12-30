"use client";
import { useId, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { FormField, Input } from "@/components/ui/form";
import { Sheet } from "@/components/ui/sheet";
import { useSave } from "@/components/attendance/use-save";
import type { ActionResult } from "@/lib/action-types";
import { saveLeave } from "./actions";

export function Editor({
  kind,
  onSave,
  onOpenChange,
  label,
  children,
  primary,
  initialOpen,
  submit,
  disabled,
  description,
}: {
  label: string;
  children: ReactNode;
  primary?: boolean;
  initialOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  submit: string;
  disabled?: boolean;
  description?: string;
} & (
  | { kind: Parameters<typeof saveLeave>[0]; onSave?: never }
  | { kind?: never; onSave: (form: FormData) => Promise<ActionResult<string>> }
)) {
  const id = useId();
  const [open, setOpen] = useState(!!initialOpen);
  function changeOpen(value: boolean) {
    setOpen(value);
    onOpenChange?.(value);
  }
  const { save, pending, error } = useSave();
  const cancel = kind === "cancel" || kind === "cancelUse";
  return (
    <>
      <Button
        className="min-h-11"
        variant={primary ? "primary" : "secondary"}
        onClick={() => changeOpen(true)}
      >
        {label}
      </Button>
      <Sheet
        title={cancel ? submit : label}
        description={description}
        open={open}
        onClose={() => {
          if (!pending) changeOpen(false);
        }}
        wide={kind === "batch" || kind === "opening"}
        footer={
          <Button
            type="submit"
            form={id}
            className="min-h-11"
            variant={cancel ? "danger" : "primary"}
            disabled={pending || disabled}
          >
            {pending ? "保存中" : submit}
          </Button>
        }
      >
        <form
          id={id}
          className="grid min-w-0 gap-4 break-words"
          onSubmit={(event) => {
            event.preventDefault();
            if (disabled || pending) return;
            const form = new FormData(event.currentTarget);
            save(
              () => (onSave ? onSave(form) : saveLeave(kind, form)),
              () => changeOpen(false),
            );
          }}
        >
          <fieldset
            disabled={pending}
            className="grid min-w-0 gap-4 [&_[data-info-trigger]]:size-11"
          >
            {children}
          </fieldset>
          {error && (
            <p className="text-sm text-danger" role="alert">
              {error}
            </p>
          )}
        </form>
      </Sheet>
    </>
  );
}

export function Days({
  name,
  label,
  value,
  required,
  info,
  disabled,
  onChange,
}: {
  name: string;
  label: string;
  value?: number;
  required?: boolean;
  info?: ReactNode;
  disabled?: boolean;
  onChange?: (value: string) => void;
}) {
  const id = useId();
  return (
    <FormField label={label} htmlFor={id} required={required} info={info}>
      <Input
        id={id}
        name={name}
        type="number"
        className="min-h-11 min-w-0"
        min="0"
        step="0.5"
        defaultValue={value}
        required={required}
        disabled={disabled}
        onChange={(e) => onChange?.(e.currentTarget.value)}
      />
    </FormField>
  );
}
