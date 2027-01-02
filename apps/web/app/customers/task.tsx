"use client";
import { useState, useId, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { FormField, Input, Select } from "@/components/ui/form";
import { useToast } from "@/components/ui/toast";
import { useRowStatus, SaveStatus } from "@/components/settings/inline";
import { taskAction, completeTaskAction, reopenTaskAction } from "./actions";
import { Revision, CustomerSheet, HandlerField } from "./fields";
import { day, dueColor } from "./view";
import { formatDate } from "@/lib/format";
import type { Context, Handler } from "./data";

type Task = {
  id: string;
  revision: number;
  content: string;
  dueOn: Date;
  assignee: Handler;
  dealId: string | null;
  customerId: string;
};
export type TaskTarget = { customerId: string; dealId: string | null; assignee: Handler | null };
export function TaskEditor({
  context,
  target,
  task,
  deals,
  close,
}: {
  context: Context;
  target: TaskTarget;
  task?: Task;
  deals?: { id: string; title: string }[];
  close: () => void;
}) {
  const id = useId();
  return (
    <CustomerSheet title={task ? "予定を変更" : "予定を追加"} close={close} save={taskAction}>
      <input type="hidden" name="customerId" value={target.customerId} />
      {task && <Revision row={task} />}
      {deals ? (
        <FormField label="案件" htmlFor={id + "deal"}>
          <Select id={id + "deal"} name="dealId" defaultValue={target.dealId ?? ""}>
            <option value="">なし</option>
            {deals.map((d) => (
              <option key={d.id} value={d.id}>
                {d.title}
              </option>
            ))}
          </Select>
        </FormField>
      ) : (
        <input type="hidden" name="dealId" value={target.dealId ?? ""} />
      )}
      <FormField label="内容" htmlFor={id + "content"}>
        <Input
          name="content"
          id={id + "content"}
          defaultValue={task?.content}
          maxLength={100}
          placeholder="連絡"
        />
      </FormField>
      <FormField label="期日" htmlFor={id + "due"} required>
        <Input
          id={id + "due"}
          name="dueOn"
          type="date"
          required
          defaultValue={day(task?.dueOn ?? null)}
        />
      </FormField>
      <HandlerField context={context} current={target.assignee ?? undefined} />
    </CustomerSheet>
  );
}
export function DealNextTask({
  context,
  target,
  nextTask,
}: {
  context: Context;
  target: TaskTarget;
  nextTask: { dueOn: string; content: string } | null;
}) {
  return nextTask ? (
    <span className={dueColor(nextTask.dueOn, context.today)}>
      次の予定 {formatDate(nextTask.dueOn)} {nextTask.content}
    </span>
  ) : (
    <AddTask context={context} target={target} label="予定なし" />
  );
}
export function AddTask({
  context,
  target,
  label = "予定を追加",
}: {
  context: Context;
  target: TaskTarget;
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}>
        {label}
      </Button>
      {open && <TaskEditor context={context} target={target} close={() => setOpen(false)} />}
    </>
  );
}
export function TaskControls({
  task,
  addNext,
  children,
}: {
  task: Task;
  addNext: (target: TaskTarget) => void;
  /** What stands in place of 期日を変更. */
  children?: ReactNode;
}) {
  const toast = useToast();
  const { pending, track, status } = useRowStatus();
  const [editing, setEditing] = useState(false);
  const id = useId();
  async function complete() {
    const form = new FormData();
    form.set("id", task.id);
    form.set("expectedRevision", String(task.revision));
    const result = await track(() => completeTaskAction(form));
    if (!result.ok) return;
    form.set("expectedRevision", String(result.data.revision));
    toast("完了しました", {
      action: {
        label: "元に戻す",
        run: () => {
          void reopenTaskAction(form).then((undo) => {
            if (undo.ok) toast("元に戻しました");
            else toast(undo.error, { tone: "error" });
          });
        },
      },
      ...(!result.data.hasNext && {
        nextAction: { label: "次の予定を追加", run: () => addNext(task) },
      }),
    });
  }
  return (
    <div className="flex flex-wrap items-end gap-2">
      <Button size="sm" disabled={pending} onClick={() => void complete()}>
        完了
      </Button>
      {children ??
        (editing ? (
          <FormField label="期日" htmlFor={id}>
            <Input
              id={id}
              type="date"
              defaultValue={day(task.dueOn)}
              disabled={pending}
              autoFocus
              onChange={(e) => {
                if (!e.currentTarget.value) return;
                const form = new FormData();
                form.set("id", task.id);
                form.set("expectedRevision", String(task.revision));
                form.set("dealId", task.dealId ?? "");
                form.set("assigneeId", task.assignee.id);
                form.set("content", task.content);
                form.set("dueOn", e.currentTarget.value);
                void track(() => taskAction(form)).then((result) => {
                  if (result.ok) setEditing(false);
                });
              }}
            />
          </FormField>
        ) : (
          <Button size="sm" variant="ghost" disabled={pending} onClick={() => setEditing(true)}>
            期日を変更
          </Button>
        ))}
      {status.state === "error" && <SaveStatus asCell={false} status={status} />}
    </div>
  );
}
