"use client";

import {
  WORKFLOW_FIELD_KINDS,
  WORKFLOW_FIELD_LABELS,
  type WorkflowField,
  type WorkflowFieldKind,
  type WorkflowFormInput,
  type WorkflowStepRule,
} from "@niho-finance/db/workflow-rules";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition, type ReactNode } from "react";
import { RequestFields } from "@/app/me/requests/fields";
import { Button } from "@/components/ui/button";
import { Checkbox, FormField, Input, Select, Textarea, describedBy } from "@/components/ui/form";
import { MoneyInput } from "@/components/ui/money-input";
import { useToast } from "@/components/ui/toast";
import { formLevelErrors, type ActionError } from "@/lib/action-types";
import { formatYenDisplay } from "@/lib/format";
import { saveFormAction } from "./actions";
import { moved, MoveButtons } from "./move-buttons";

const FIELD_LIMIT = 20;
const STEP_LIMIT = 3;

function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="grid gap-4">
      <h2 id={id} className="font-bold">
        {title}
      </h2>
      {children}
    </section>
  );
}

function FieldRow({
  field,
  index,
  count,
  amountTaken,
  errors,
  onChange,
  onMove,
  onRemove,
}: {
  field: WorkflowField;
  index: number;
  count: number;
  /** Another field already holds the amount of the form. */
  amountTaken: boolean;
  errors: Record<string, string>;
  onChange: (change: Partial<WorkflowField>) => void;
  onMove: (to: number) => void;
  onRemove: () => void;
}) {
  const id = `field-${field.key}`;
  const name = field.label || `項目 ${index + 1}`;
  const error = errors[`fields.${index}.label`] ?? errors[`fields.${index}`];
  const detail = errors[`fields.${index}.options`] ?? errors[`fields.${index}.unit`];
  return (
    <li className="grid gap-2 py-3">
      {/* The name keeps a line of its own until the column is wide enough for one row. */}
      <div className="grid grid-cols-[7.5rem_minmax(0,1fr)_auto] items-center gap-2 @xl:grid-cols-[minmax(0,1fr)_7.5rem_auto_auto]">
        <Input
          id={id}
          aria-label={`項目 ${index + 1} の名前`}
          placeholder="項目の名前"
          value={field.label}
          maxLength={40}
          className="col-span-full max-md:min-h-11 @xl:col-span-1"
          onChange={(event) => onChange({ label: event.target.value })}
          {...describedBy(id, { error })}
        />
        <Select
          aria-label={`${name}の種類`}
          value={field.kind}
          className="max-md:min-h-11"
          onChange={(event) => onChange({ kind: event.target.value as WorkflowFieldKind })}
        >
          {WORKFLOW_FIELD_KINDS.map((kind) => (
            <option key={kind} value={kind} disabled={kind === "amount" && amountTaken}>
              {WORKFLOW_FIELD_LABELS[kind]}
            </option>
          ))}
        </Select>
        <Checkbox
          id={`${id}-required`}
          label="必須"
          aria-label={`${name}を必須にする`}
          checked={field.required}
          className="max-md:min-h-11"
          onChange={(event) => onChange({ required: event.target.checked })}
        />
        <span className="inline-flex items-center justify-self-end">
          <MoveButtons name={name} index={index} count={count} onMove={onMove} />
          <Button
            size="sm"
            variant="ghost"
            className="max-md:min-h-11"
            aria-label={`${name}を削除`}
            onClick={onRemove}
          >
            削除
          </Button>
        </span>
      </div>
      {error ? (
        <p id={`${id}-error`} role="alert" className="text-[12px] font-bold text-danger">
          {error}
        </p>
      ) : null}
      {field.kind === "select" ? (
        <FormField label="候補" htmlFor={`${id}-options`} help="1 行に 1 つ" error={detail}>
          <Textarea
            id={`${id}-options`}
            value={field.options.join("\n")}
            onChange={(event) => onChange({ options: event.target.value.split("\n") })}
            {...describedBy(`${id}-options`, { help: true, error: detail })}
          />
        </FormField>
      ) : field.kind === "number" ? (
        <FormField label="単位" htmlFor={`${id}-unit`} error={detail} className="max-w-32">
          <Input
            id={`${id}-unit`}
            value={field.unit}
            maxLength={10}
            placeholder="個"
            className="max-md:min-h-11"
            onChange={(event) => onChange({ unit: event.target.value })}
            {...describedBy(`${id}-unit`, { error: detail })}
          />
        </FormField>
      ) : null}
    </li>
  );
}

function StepRow({
  step,
  index,
  approvers,
  hasAmount,
  errors,
  onChange,
  onRemove,
}: {
  step: WorkflowStepRule;
  index: number;
  approvers: readonly { id: string; name: string }[];
  hasAmount: boolean;
  errors: Record<string, string>;
  onChange: (change: Partial<WorkflowStepRule>) => void;
  onRemove?: () => void;
}) {
  const id = `step-${index}`;
  const person = errors[`steps.${index}.userId`] ?? errors[`steps.${index}`];
  const amount = errors[`steps.${index}.minAmount`];
  const missing =
    step.approver === "user" && !approvers.some(({ id: userId }) => userId === step.userId);
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3 py-3 @xl:grid-cols-[minmax(0,1fr)_12rem_4rem]">
      <FormField label={`${index + 1} 段目`} htmlFor={id} error={person}>
        <Select
          id={id}
          className="max-md:min-h-11"
          value={step.approver === "user" ? `user:${step.userId ?? ""}` : step.approver}
          onChange={(event) => {
            const { value } = event.target;
            onChange(
              value === "manager" || value === "default"
                ? { approver: value, userId: null }
                : { approver: "user", userId: value.slice("user:".length) },
            );
          }}
          {...describedBy(id, { error: person })}
        >
          <option value="manager">上長</option>
          <option value="default">管理者</option>
          <optgroup label="指定した人">
            {missing ? (
              <option value={`user:${step.userId ?? ""}`}>承認できない利用者</option>
            ) : null}
            {approvers.map(({ id: userId, name }) => (
              <option key={userId} value={`user:${userId}`}>
                {name}
              </option>
            ))}
          </optgroup>
        </Select>
      </FormField>
      {index > 0 && hasAmount ? (
        <FormField
          label="この額以上のとき（円）"
          htmlFor={`${id}-amount`}
          error={amount}
          className="@max-xl:order-last @max-xl:col-span-full"
        >
          <MoneyInput
            id={`${id}-amount`}
            value={step.minAmount ?? ""}
            placeholder="常に"
            className="max-md:min-h-11"
            onValueChange={(value) => onChange({ minAmount: value.trim() ? value : null })}
            {...describedBy(`${id}-amount`, { error: amount })}
          />
        </FormField>
      ) : (
        <span className="@max-xl:hidden" />
      )}
      {onRemove ? (
        <Button
          size="sm"
          variant="ghost"
          className="mt-6 justify-self-end max-md:min-h-11"
          aria-label={`${index + 1} 段目を削除`}
          onClick={onRemove}
        >
          削除
        </Button>
      ) : null}
    </li>
  );
}

export function FormEditor({
  form,
  initial,
  approvers,
}: {
  form?: { id: string; revision: number };
  initial: WorkflowFormInput;
  approvers: readonly { id: string; name: string }[];
}) {
  const prefix = useId();
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [error, setError] = useState<ActionError | null>(null);
  const [input, setInput] = useState<WorkflowFormInput>(() => ({
    name: initial.name,
    description: initial.description,
    fields: initial.fields.map((field) => ({ ...field, options: [...field.options] })),
    steps: initial.steps.map((step) => ({
      ...step,
      minAmount: step.minAmount && formatYenDisplay(BigInt(step.minAmount)),
    })),
    attachment: initial.attachment,
    accountantVisible: initial.accountantVisible,
  }));
  const errors = error?.fieldErrors ?? {};
  const { fields, steps } = input;
  const hasAmount = fields.some(({ kind }) => kind === "amount");
  const update = (change: Partial<WorkflowFormInput>) =>
    setInput((before) => ({ ...before, ...change }));
  const changeField = (index: number, change: Partial<WorkflowField>) =>
    update({
      fields: fields.map((field, at) => (at === index ? { ...field, ...change } : field)),
    });
  const changeStep = (index: number, change: Partial<WorkflowStepRule>) =>
    update({ steps: steps.map((step, at) => (at === index ? { ...step, ...change } : step)) });

  function save() {
    start(async () => {
      setError(null);
      const result = await saveFormAction(form?.id ?? null, form?.revision, {
        ...input,
        fields: fields.map((field) => ({
          ...field,
          options:
            field.kind === "select"
              ? field.options.map((option) => option.trim()).filter(Boolean)
              : [],
          unit: field.kind === "number" ? field.unit : "",
        })),
        // The first step always applies, and a form without an amount has no condition to meet.
        steps: steps.map((step, index) => ({
          ...step,
          minAmount: index && hasAmount ? (step.minAmount?.replaceAll(",", "") ?? null) : null,
        })),
      });
      if (!result.ok) {
        setError(result);
        return;
      }
      toast("様式を保存しました");
      router.push("/settings/request-forms");
      router.refresh();
    });
  }

  const shown = (key: string) =>
    key === "name" || key === "description" || /^(fields|steps)\.\d+/.test(key);
  // Shown beside the settings on PC and folded on phones, so the ids must differ.
  const sample = (place: string) => (
    <div inert className="grid gap-4 rounded-card border border-border p-5">
      <p className="break-words text-lg font-bold">{input.name || "様式の名前"}</p>
      <FormField label="件名" htmlFor={`${place}-title`}>
        <Input id={`${place}-title`} placeholder={input.name} />
      </FormField>
      <RequestFields
        prefix={place}
        fields={fields.map((field) => ({
          ...field,
          options: field.options.map((option) => option.trim()).filter(Boolean),
        }))}
      />
      {input.attachment === "none" ? null : (
        <FormField
          label="添付"
          htmlFor={`${place}-attachment`}
          required={input.attachment === "required"}
        >
          <Input id={`${place}-attachment`} type="file" />
        </FormField>
      )}
    </div>
  );

  return (
    <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
      <form
        className="@container grid min-w-0 content-start gap-8"
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <div className="grid gap-4">
          <FormField label="名前" htmlFor={`${prefix}-name`} required error={errors.name}>
            <Input
              id={`${prefix}-name`}
              value={input.name}
              maxLength={40}
              required
              className="max-md:min-h-11"
              onChange={(event) => update({ name: event.target.value })}
              {...describedBy(`${prefix}-name`, { error: errors.name })}
            />
          </FormField>
          <FormField label="補足" htmlFor={`${prefix}-description`} error={errors.description}>
            <Input
              id={`${prefix}-description`}
              value={input.description}
              maxLength={100}
              className="max-md:min-h-11"
              onChange={(event) => update({ description: event.target.value })}
              {...describedBy(`${prefix}-description`, { error: errors.description })}
            />
          </FormField>
        </div>
        <Section title="項目">
          {fields.length ? (
            <ol className="divide-y divide-border border-y border-border">
              {fields.map((field, index) => (
                <FieldRow
                  key={field.key}
                  field={field}
                  index={index}
                  count={fields.length}
                  amountTaken={hasAmount && field.kind !== "amount"}
                  errors={errors}
                  onChange={(change) => changeField(index, change)}
                  onMove={(to) => update({ fields: moved(fields, index, to) })}
                  onRemove={() => update({ fields: fields.filter((_, at) => at !== index) })}
                />
              ))}
            </ol>
          ) : null}
          <div>
            <Button
              disabled={fields.length >= FIELD_LIMIT}
              className="max-md:min-h-11"
              onClick={() =>
                update({
                  fields: [
                    ...fields,
                    {
                      key: `f${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`,
                      label: "",
                      kind: "text",
                      required: false,
                      options: [],
                      unit: "",
                    },
                  ],
                })
              }
            >
              項目を足す
            </Button>
          </div>
        </Section>
        <Section title="承認">
          <ol className="divide-y divide-border border-y border-border">
            {steps.map((step, index) => (
              <StepRow
                key={index}
                step={step}
                index={index}
                approvers={approvers}
                hasAmount={hasAmount}
                errors={errors}
                onChange={(change) => changeStep(index, change)}
                {...(steps.length > 1
                  ? {
                      onRemove: () =>
                        update({
                          steps: steps
                            .filter((_, at) => at !== index)
                            .map((rest, at) => (at ? rest : { ...rest, minAmount: null })),
                        }),
                    }
                  : {})}
              />
            ))}
          </ol>
          {steps.length < STEP_LIMIT ? (
            <div>
              <Button
                className="max-md:min-h-11"
                onClick={() =>
                  update({
                    steps: [...steps, { approver: "default", userId: null, minAmount: null }],
                  })
                }
              >
                承認を足す
              </Button>
            </div>
          ) : null}
        </Section>
        <Section title="添付と閲覧">
          <FormField label="添付" htmlFor={`${prefix}-attachment`} className="max-w-60">
            <Select
              id={`${prefix}-attachment`}
              value={input.attachment}
              className="max-md:min-h-11"
              onChange={(event) =>
                update({ attachment: event.target.value as WorkflowFormInput["attachment"] })
              }
            >
              <option value="optional">任意</option>
              <option value="required">必須</option>
              <option value="none">なし</option>
            </Select>
          </FormField>
          <Checkbox
            id={`${prefix}-accountant`}
            label="経理にも申請を見せる"
            checked={input.accountantVisible}
            className="max-md:min-h-11"
            onChange={(event) => update({ accountantVisible: event.target.checked })}
          />
        </Section>
        {formLevelErrors(error, shown).map((message) => (
          <p key={message} role="alert" className="text-sm font-bold text-danger">
            {message}
          </p>
        ))}
        <div>
          <Button type="submit" variant="primary" disabled={pending} className="max-md:min-h-11">
            {pending ? "保存中" : "保存"}
          </Button>
        </div>
      </form>
      <aside className="min-w-0 max-lg:hidden">
        <div className="sticky top-6 grid gap-3">
          <h2 className="font-bold">見本</h2>
          {sample("sample")}
        </div>
      </aside>
      <details className="lg:hidden">
        <summary className="min-h-11 cursor-pointer font-bold">見本</summary>
        {sample("sample-sm")}
      </details>
    </div>
  );
}
