"use client";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { FormField, Input } from "@/components/ui/form";
import { useFormSubmit, useRowStatus, SaveStatus } from "@/components/settings/inline";
import { stageSettingsAction } from "../actions";
import type { Context, Stage } from "../data";

function StageName({ stage, label }: { stage?: Stage; label: string }) {
  const id = useId();
  const [name, setName] = useState(stage?.name ?? "");
  const { onSubmit, error, pending } = useFormSubmit(stageSettingsAction, { reset: false });
  return (
    <form onSubmit={onSubmit} className="flex flex-wrap items-end gap-2">
      {stage && <input type="hidden" name="id" value={stage.id} />}
      <FormField label={label} htmlFor={id}>
        <Input
          id={id}
          name="name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          required
          maxLength={20}
        />
      </FormField>
      <Button type="submit" disabled={pending || name.trim() === (stage?.name ?? "")}>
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
export function StageSettings({
  stages,
  context,
  planning,
}: {
  stages: Stage[];
  context: Context;
  planning: boolean;
}) {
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
      <StageName key={stages.length} label="進行中のフェーズを追加" />
      <SaveStatus asCell={false} status={status} />
      {stages.map((stage, index) => (
        <div key={stage.id} className="flex flex-wrap items-end gap-3 border-b border-border py-3">
          <StageName
            key={stage.name}
            stage={stage}
            label={context.states[stage.kind] + (stage.isActive ? "" : "・停止中")}
          />
          <Button disabled={pending || index === 0} onClick={() => move(index, -1)}>
            上へ
          </Button>
          <Button disabled={pending || index === stages.length - 1} onClick={() => move(index, 1)}>
            下へ
          </Button>
          {planning && stage.isActive && stage.kind === "open" && (
            <label className="flex min-h-11 items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={stage.inOutlook}
                disabled={pending}
                onChange={(event) => {
                  const form = new FormData();
                  form.set("id", stage.id);
                  form.set("inOutlook", String(event.currentTarget.checked));
                  void track(() => stageSettingsAction(form));
                }}
              />
              見込みに入れる
            </label>
          )}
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
