"use client";
import { type ReactNode, useState, useId, useRef } from "react";
import { Button } from "@/components/ui/button";
import { MoneyInput } from "@/components/ui/money-input";
import { FormField, Input, Select, Textarea } from "@/components/ui/form";
import { useRowStatus, SaveStatus } from "@/components/settings/inline";
import { CustomerSheet, HandlerField, ResultFields, Revision, StageOptions } from "./fields";
import { dealAction, changeStageAction, searchCustomersAction } from "./actions";
import { closed, day } from "./view";
import type { Stage, Context, Handler } from "./data";
import type { Customer } from "./customer-editor";

type Deal = Customer["deals"][number];
type Props = { context: Context; stages: Stage[] };
type Choices = { rows: { id: string; name: string }[]; more: boolean };
/** Every customer in one list; a search box only when they are more than the list holds. */
function CustomerField({ initial }: { initial: Choices }) {
  const id = useId();
  const [rows, setRows] = useState(initial.rows);
  const latest = useRef(0);
  const { track, status } = useRowStatus();
  return (
    <>
      {initial.more && (
        <FormField label="顧客の検索" htmlFor={id + "search"}>
          <Input
            id={id + "search"}
            type="search"
            maxLength={100}
            onChange={(event) => {
              const turn = ++latest.current;
              const search = event.currentTarget.value;
              setTimeout(() => {
                if (turn !== latest.current) return;
                void track(() => searchCustomersAction(search)).then((result) => {
                  if (result.ok && turn === latest.current) setRows(result.data.rows);
                });
              }, 250);
            }}
          />
        </FormField>
      )}
      <FormField label="顧客" htmlFor={id} required>
        <Select id={id} name="customerId" required>
          <option value="">{rows.length ? "選択" : "該当なし"}</option>
          {rows.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
      </FormField>
      {status.state === "error" && <SaveStatus asCell={false} status={status} />}
    </>
  );
}
export function DealEditor({
  context,
  stages,
  deal,
  customerId,
  customers,
}: { deal?: Deal; customerId?: string; customers?: Choices } & Props) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const title = deal ? "案件を変更" : "案件を追加";
  return (
    <>
      <Button
        variant={customers ? "primary" : "secondary"}
        size={customers ? "md" : "sm"}
        onClick={() => setOpen(true)}
      >
        {deal ? "変更" : title}
      </Button>
      {open && (
        <CustomerSheet title={title} save={dealAction} close={() => setOpen(false)}>
          {customers ? (
            <CustomerField initial={customers} />
          ) : (
            <input type="hidden" name="customerId" value={customerId} />
          )}
          {deal && <Revision row={deal} />}
          <DealFields
            context={context}
            deal={deal}
            stage={
              <>
                {!deal ? (
                  <FormField label="フェーズ" htmlFor={id + "stage"}>
                    <Select
                      id={id + "stage"}
                      name="stageId"
                      defaultValue={stages.find((s) => s.kind === "open")?.id}
                    >
                      <StageOptions stages={stages.filter((s) => !closed(s.kind))} />
                    </Select>
                  </FormField>
                ) : (
                  <input type="hidden" name="stageId" value={deal.stageId} />
                )}
              </>
            }
            result={
              <>
                {deal && closed(deal.stage.kind) && (
                  <ResultFields context={context} kind={deal.stage.kind} deal={deal} />
                )}
              </>
            }
          />
        </CustomerSheet>
      )}
    </>
  );
}
export function DealFields({
  context,
  deal,
  stage,
  result,
}: {
  context: Context;
  deal?:
    | {
        title: string;
        amount: bigint | null;
        expectedOn: Date | string | null;
        assignee?: Handler | null;
        memo: string | null;
      }
    | undefined;
  stage?: ReactNode;
  result?: ReactNode;
}) {
  const id = useId();
  return (
    <>
      <FormField label="件名" htmlFor={id + "title"} required>
        <Input id={id + "title"} name="title" defaultValue={deal?.title} required maxLength={100} />
      </FormField>
      {stage}
      <FormField label="見込み金額（税抜）" htmlFor={id + "amount"}>
        <MoneyInput
          id={id + "amount"}
          name="amount"
          defaultValue={deal?.amount?.toString() ?? ""}
          placeholder="未定"
        />
      </FormField>
      <FormField label="受注予定日" htmlFor={id + "date"}>
        <Input
          id={id + "date"}
          name="expectedOn"
          type="date"
          defaultValue={
            typeof deal?.expectedOn === "string" ? deal.expectedOn : day(deal?.expectedOn ?? null)
          }
        />
      </FormField>
      <HandlerField context={context} current={deal?.assignee} optional />
      {result}
      <FormField label="メモ" htmlFor={id + "memo"}>
        <Textarea id={id + "memo"} name="memo" defaultValue={deal?.memo ?? ""} maxLength={2000} />
      </FormField>
    </>
  );
}

export function StageSelect({
  context,
  stages,
  deal,
  compact = false,
}: { deal: { id: string; stageId: string; revision: number }; compact?: boolean } & Props) {
  const id = useId();
  const [result, setResult] = useState<Stage | null>(null);
  const { track, pending, status } = useRowStatus();
  const select = (
    <Select
      id={id}
      aria-label={compact ? "フェーズ" : undefined}
      value={deal.stageId}
      disabled={pending}
      onChange={(event) => {
        const stage = stages.find((s) => s.id === event.currentTarget.value);
        if (!stage) return;
        if (closed(stage.kind)) setResult(stage);
        else {
          const form = new FormData();
          form.set("id", deal.id);
          form.set("expectedRevision", String(deal.revision));
          form.set("stageId", stage.id);
          void track(() => changeStageAction(form));
        }
      }}
    >
      <StageOptions stages={stages} />
    </Select>
  );
  return (
    <>
      {compact ? (
        select
      ) : (
        <FormField label="フェーズ" htmlFor={id}>
          {select}
        </FormField>
      )}
      {status.state === "error" && <SaveStatus status={status} asCell={false} />}
      {result && (
        <CustomerSheet title={result.name} close={() => setResult(null)} save={changeStageAction}>
          <Revision row={deal} />
          <input type="hidden" name="stageId" value={result.id} />
          <ResultFields context={context} kind={result.kind} />
        </CustomerSheet>
      )}
    </>
  );
}
