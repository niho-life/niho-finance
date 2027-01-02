"use client";

import type { WorkflowField } from "@niho-finance/db/workflow-rules";
import { Checkbox, FormField, Input, Select, Textarea, describedBy } from "@/components/ui/form";
import { MoneyInput } from "@/components/ui/money-input";

export type RequestValues = Record<string, string | boolean>;

/** The fields of a form as the applicant fills them in. The editor shows the same ones as a sample. */
export function RequestFields({
  prefix,
  fields,
  values = {},
  errors = {},
  onAmount,
}: {
  prefix: string;
  fields: readonly WorkflowField[];
  values?: RequestValues;
  errors?: Record<string, string>;
  onAmount?: (amount: string) => void;
}) {
  return fields.map((field) => {
    const name = `field:${field.key}`;
    const id = `${prefix}-${field.key}`;
    const error = errors[name];
    const value = values[field.key];
    const text = typeof value === "string" ? value : "";
    const label = field.label || "名称未設定";
    const control = {
      id,
      name,
      required: field.required,
      className: "max-md:min-h-11",
      ...describedBy(id, { error }),
    };

    if (field.kind === "check")
      return (
        <div key={field.key} className="flex flex-col gap-1">
          <Checkbox
            id={id}
            name={name}
            value="true"
            label={label}
            required={field.required}
            defaultChecked={value === true}
            className="max-md:min-h-11"
            {...describedBy(id, { error })}
          />
          {error ? (
            <p id={`${id}-error`} role="alert" className="text-[12px] font-bold text-danger">
              {error}
            </p>
          ) : null}
        </div>
      );

    return (
      <FormField
        key={field.key}
        label={
          field.kind === "amount"
            ? `${label}（円）`
            : field.kind === "number" && field.unit
              ? `${label}（${field.unit}）`
              : label
        }
        htmlFor={id}
        required={field.required}
        error={error}
        className={field.kind === "longText" || field.kind === "text" ? "" : "sm:max-w-60"}
      >
        {field.kind === "longText" ? (
          <Textarea {...control} defaultValue={text} maxLength={2000} />
        ) : field.kind === "select" ? (
          <Select {...control} defaultValue={text}>
            <option value="">{field.required ? "選択してください" : "—"}</option>
            {field.options.map((option) => (
              <option key={option}>{option}</option>
            ))}
          </Select>
        ) : field.kind === "amount" ? (
          <MoneyInput
            {...control}
            defaultValue={text.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}
            {...(onAmount ? { onValueChange: onAmount } : {})}
          />
        ) : (
          <Input
            {...control}
            defaultValue={text}
            {...(field.kind === "date"
              ? { type: "date" }
              : field.kind === "number"
                ? { inputMode: "decimal" as const, autoComplete: "off" }
                : { maxLength: 200 })}
          />
        )}
      </FormField>
    );
  });
}
