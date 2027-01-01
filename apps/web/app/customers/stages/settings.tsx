"use client";
import { useId } from "react";
import { Button } from "@/components/ui/button";
import { FormField, Input } from "@/components/ui/form";
import { useFormSubmit, useRowStatus, SaveStatus } from "@/components/settings/inline";
import { stageSettingsAction } from "../actions";
import type { Context, Stage } from "../data";

function StageName({ stage }: { stage?: Stage }) {
  const id = useId();
  const { onSubmit, error, pending } = useFormSubmit(stageSettingsAction, { reset: !stage });
  return (
    <form onSubmit={onSubmit} className="flex flex-wrap items-end gap-2">
      {stage && <input type="hidden" name="id" value={stage.id} />}
      <FormField label={stage ? "名前" : "進行中のフェーズを追加"} htmlFor={id}>
        <Input id={id} name="name" defaultValue={stage?.name} required maxLength={20} />
      </FormField>
      <Button type="submit" disabled={pending}>
        {stage ? "保存" : "追加"}
      </Button>
      {error && (
        <span role="alert" className="text-danger">
          {error.error}
        </span>
      )}
    </form>
  );
}
export function StageSettings({ stages, context }: { stages: Stage[]; context: Context }) {
  const { pending, track, status } = useRowStatus();
  function move(index: number, direction: number) {
    const ids = stages.map((s) => s.id);
    const [id] = ids.splice(index, 1);
    ids.splice(index + direction, 0, id!);
    const form = new FormData();
    ids.forEach((value) => form.append("order", value));
    void track(() => stageSettingsAction(form));
  }
  return (
    <>
      <StageName />
      <SaveStatus asCell={false} status={status} />
      {stages.map((stage, index) => (
        <div key={stage.id} className="flex flex-wrap items-end gap-3 border-b border-border py-3">
          <span>
            {context.states[stage.kind]}
            {!stage.isActive && "・停止中"}
          </span>
          <StageName key={stage.name} stage={stage} />
          <Button disabled={pending || index === 0} onClick={() => move(index, -1)}>
            上へ
          </Button>
          <Button disabled={pending || index === stages.length - 1} onClick={() => move(index, 1)}>
            下へ
          </Button>
          {stage.kind === "open" && (
            <Button
              disabled={pending}
              onClick={() => {
                const form = new FormData();
                form.set("id", stage.id);
                form.set("active", String(!stage.isActive));
                void track(() => stageSettingsAction(form));
              }}
            >
              {stage.isActive ? "使うのをやめる" : "戻す"}
            </Button>
          )}
        </div>
      ))}
    </>
  );
}
