"use client";
import { useState, useRef, useId, useEffect, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Checkbox, FormField, Input, Select } from "@/components/ui/form";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useFormSubmit } from "@/components/settings/inline";
import { useToast } from "@/components/ui/toast";
import { useDraftNavigation } from "@/lib/use-draft-navigation";
import { formatDateTime } from "@/lib/format";
import type { listCustomerHistory } from "@niho-finance/db";
import type { Customer } from "../customer-editor";
import type { Context, Stage } from "../data";
import {
  CustomerSheet,
  HandlerField,
  Options,
  ResultFields,
  Revision,
  StageOptions,
} from "../fields";
import { recordAction } from "../actions";
import { closed, dueChoices } from "../view";

type RecordRow = Extract<
  Awaited<ReturnType<typeof listCustomerHistory>>["rows"][number],
  { kind: "record" }
>["row"];
type RecordCustomer = {
  id: string;
  contacts: Pick<Customer["contacts"][number], "id" | "name">[];
  deals: Pick<Customer["deals"][number], "id" | "title" | "stage" | "revision" | "stageId">[];
};
type Props = { customer: RecordCustomer; context: Context; stages: Stage[] };
const FIELD_GRID = "grid min-w-0 grid-cols-2 items-end gap-3";
function RecordFields({
  context,
  customer,
  record,
  focus,
  children,
}: {
  context: Context;
  customer: RecordCustomer;
  record?: RecordRow;
  focus?: boolean;
  children?: ReactNode;
}) {
  const id = useId();
  const [showTime, setShowTime] = useState(false);
  const [changed, setChanged] = useState(false);
  const content = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (focus) content.current?.focus();
  }, [focus]);
  return (
    <>
      <FormField label="内容" htmlFor={id + "body"} required>
        <textarea
          ref={content}
          className="control min-h-20"
          rows={3}
          name="content"
          id={id + "body"}
          required
          maxLength={5000}
          defaultValue={record?.content}
        />
      </FormField>
      {record && !changed && (
        <input type="hidden" name="originalAt" value={record.occurredAt.toISOString()} />
      )}
      <div className={FIELD_GRID}>
        <FormField label="種別" htmlFor={id + "kind"}>
          <Select name="kind" id={id + "kind"} defaultValue={record?.kind ?? "phone"}>
            <Options labels={context.records} />
          </Select>
        </FormField>
        {showTime ? (
          <FormField label="日時" htmlFor={id + "at"}>
            <Input
              id={id + "at"}
              name={changed || !record ? "occurredAt" : undefined}
              type="datetime-local"
              defaultValue={
                record
                  ? formatDateTime(record.occurredAt).replaceAll("/", "-").replace(" ", "T")
                  : ""
              }
              onChange={() => setChanged(true)}
            />
          </FormField>
        ) : (
          <div className="flex min-w-0 flex-col gap-1">
            <span className="text-[12px] font-bold text-muted">日時</span>
            <Button
              className="num min-w-0 justify-start px-2 text-[13px] font-normal"
              aria-label="日時を変える"
              onClick={() => setShowTime(true)}
            >
              {record ? formatDateTime(record.occurredAt) : "今"}
            </Button>
          </div>
        )}
        {(customer.contacts.length > 0 || record?.contactId) && (
          <FormField label="連絡先" htmlFor={id + "contact"}>
            <Select name="contactId" id={id + "contact"} defaultValue={record?.contactId ?? ""}>
              <option value="">なし</option>
              {customer.contacts.map((c) => (
                <option value={c.id} key={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          </FormField>
        )}
        {children}
      </div>
    </>
  );
}
export function EditRecord({
  customer,
  context,
  record,
}: {
  customer: RecordCustomer;
  context: Context;
  record: RecordRow;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <>
      <Button onClick={() => setOpen(true)}>編集</Button>
      {open && (
        <CustomerSheet title="対応を編集" save={recordAction} close={() => setOpen(false)}>
          <Revision row={record} />
          <RecordFields context={context} customer={customer} record={record}>
            <FormField label="案件" htmlFor={id}>
              <Select name="dealId" id={id} defaultValue={record.dealId ?? ""}>
                <option value="">なし</option>
                {customer.deals.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.title}
                  </option>
                ))}
              </Select>
            </FormField>
          </RecordFields>
        </CustomerSheet>
      )}
    </>
  );
}
export function RecordForm({
  customer,
  context,
  stages,
  selected,
  select,
  task,
  onSaved,
}: Props & {
  selected: string;
  select: (id: string) => void;
  task?: Pick<Customer["tasks"][number], "id" | "revision">;
  onSaved: () => void;
}) {
  const [dirty, setDirty] = useState(false);
  const [due, setDue] = useState("");
  const [planning, setPlanning] = useState(false);
  const [change, setChange] = useState({ dealId: "", stageId: "" });
  const stageId = change.dealId === selected ? change.stageId : "";
  const id = useId();
  const submitting = useRef(false);
  const router = useRouter();
  const navigation = useDraftNavigation(dirty);
  const toast = useToast();
  const deal = customer.deals.find((d) => d.id === selected);
  const stage = stages.find((s) => s.id === stageId);
  const { onSubmit, pending, error } = useFormSubmit(
    async (form) => {
      try {
        return await recordAction(form);
      } finally {
        submitting.current = false;
      }
    },
    {
      onSuccess: () => {
        setDirty(false);
        toast("記録しました");
        onSaved();
      },
    },
  );
  return (
    <section className="min-w-0">
      <form
        className="grid min-w-0 gap-3"
        onChange={() => setDirty(true)}
        onSubmit={(event) => {
          if (submitting.current) {
            event.preventDefault();
            return;
          }
          submitting.current = true;
          onSubmit(event);
        }}
      >
        <fieldset disabled={pending} className="grid min-w-0 gap-3">
          <input type="hidden" name="customerId" value={customer.id} />
          <RecordFields customer={customer} context={context} focus={!!task}>
            {customer.deals.length > 0 && (
              <FormField label="案件" htmlFor={id + "deal"}>
                <Select
                  id={id + "deal"}
                  name="dealId"
                  value={selected}
                  onChange={(event) => {
                    setChange({ dealId: "", stageId: "" });
                    select(event.currentTarget.value);
                  }}
                >
                  <option value="">なし</option>
                  {customer.deals.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.title}
                    </option>
                  ))}
                </Select>
              </FormField>
            )}
            {deal && (
              <FormField label="フェーズ" htmlFor={id + "stage"}>
                <input type="hidden" name="dealRevision" value={deal.revision} />
                <Select
                  id={id + "stage"}
                  name="stageId"
                  value={stageId}
                  onChange={(e) => setChange({ dealId: selected, stageId: e.currentTarget.value })}
                >
                  <option value="">{deal.stage.name}</option>
                  <StageOptions stages={stages.filter((s) => s.id !== deal.stageId)} />
                </Select>
              </FormField>
            )}
            {stage && closed(stage.kind) && (
              <ResultFields key={stage.id} context={context} kind={stage.kind} />
            )}
          </RecordFields>
          {task && (
            <>
              <input type="hidden" name="taskRevision" value={task.revision} />
              <Checkbox
                className="min-h-11"
                name="completeTask"
                defaultChecked
                value={task.id}
                label="この予定を完了にする"
              />
            </>
          )}
          <div role="group" aria-labelledby={id + "plan"} className="grid min-w-0 gap-2">
            <span id={id + "plan"} className="text-[12px] font-bold text-muted">
              次の予定
            </span>
            <div className="flex flex-wrap gap-2">
              {dueChoices(context.today).map(([label, value]) => (
                <Button
                  key={label}
                  size="sm"
                  className="aria-pressed:border-primary aria-pressed:text-primary-ink"
                  aria-pressed={due === value}
                  onClick={() => {
                    setDue(due === value ? "" : value);
                    setPlanning(due !== value);
                    setDirty(true);
                  }}
                >
                  {label}
                </Button>
              ))}
              {!planning && (
                <Button size="sm" onClick={() => setPlanning(true)}>
                  日付を選ぶ
                </Button>
              )}
            </div>
            {planning && (
              <div className={FIELD_GRID}>
                <FormField label="期日" htmlFor={id + "due"}>
                  <Input
                    id={id + "due"}
                    type="date"
                    name="dueOn"
                    value={due}
                    onChange={(e) => setDue(e.currentTarget.value)}
                  />
                </FormField>
                <HandlerField context={context} />
                <FormField label="予定の内容" htmlFor={id + "next"} className="col-span-2">
                  <Input id={id + "next"} name="nextContent" maxLength={100} placeholder="連絡" />
                </FormField>
              </div>
            )}
          </div>
          <Button variant="primary" type="submit" disabled={pending}>
            対応を記録
          </Button>
        </fieldset>
        {error && (
          <p role="alert" className="text-danger">
            {error.error}
          </p>
        )}
      </form>
      <ConfirmDialog
        open={!!navigation.destination}
        onCancel={navigation.cancelNavigation}
        onConfirm={() => {
          if (navigation.destination) router.push(navigation.destination);
          navigation.cancelNavigation();
        }}
        title="入力を破棄しますか"
        confirmLabel="破棄して移動"
      />
    </section>
  );
}
