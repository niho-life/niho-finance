"use client";

import { useFormSubmit } from "@/components/settings/inline";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/form";
import { useToast } from "@/components/ui/toast";
import { saveSegmentAllocationAction } from "./allocation-actions";

export function AllocationForm({
  year,
  segments,
  weights,
}: {
  year: string;
  segments: readonly { id: string; name: string }[];
  weights: Record<string, number>;
}) {
  const toast = useToast();
  const { error, pending, onSubmit } = useFormSubmit(
    (form) => saveSegmentAllocationAction(year, form),
    { reset: false, onSuccess: () => toast("共通費の比率を保存しました") },
  );
  return (
    <form className="mt-3 grid max-w-md gap-2" onSubmit={onSubmit}>
      {segments.map(({ id, name }) => (
        <label
          key={id}
          className="grid grid-cols-[1fr_7rem] items-center gap-2 border-b border-border py-1 text-sm"
        >
          <span>{name}（%）</span>
          <Input
            name={`weight:${id}`}
            type="number"
            min="0"
            max="100"
            step="0.01"
            defaultValue={weights[id] === undefined ? "" : (weights[id] ?? 0) / 100}
          />
        </label>
      ))}
      <p className="text-xs text-muted">比率の合計を100%にします。</p>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error.error}
        </p>
      ) : null}
      <Button type="submit" size="sm" className="justify-self-start" disabled={pending}>
        比率を保存する
      </Button>
    </form>
  );
}
