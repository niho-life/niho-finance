"use client";

import { useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { FormField, Input } from "@/components/ui/form";
import { updateTemplateAction } from "./actions";

export function TemplateRow({
  id,
  name,
  updatedAt,
  summary,
}: {
  id: string;
  name: string;
  updatedAt: string;
  summary: string;
}) {
  const field = useId();
  const [editing, setEditing] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState("");

  function save(change: { name: string } | { isActive: false }) {
    startTransition(async () => {
      const result = await updateTemplateAction(id, { ...change, updatedAt });
      if (!result.ok) {
        setError(result.fieldErrors.name ?? result.error);
        return;
      }
      setError("");
      setEditing(false);
      setStopping(false);
    });
  }

  return (
    <li className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-3">
      <div className="min-w-0 flex-1 basis-52 wrap-anywhere">
        {editing ? (
          <form
            className="grid gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              const value = new FormData(event.currentTarget).get("name");
              if (typeof value === "string") save({ name: value });
            }}
          >
            <FormField label="名前" htmlFor={field} error={error}>
              <Input id={field} name="name" defaultValue={name} required maxLength={60} />
            </FormField>
            <div className="flex flex-wrap gap-2">
              <Button variant="primary" type="submit" disabled={pending}>
                保存する
              </Button>
              <Button
                disabled={pending}
                onClick={() => {
                  setEditing(false);
                  setError("");
                }}
              >
                キャンセル
              </Button>
            </div>
          </form>
        ) : (
          <button
            type="button"
            className="max-w-full text-left font-bold underline underline-offset-4"
            onClick={() => setEditing(true)}
          >
            {name}
          </button>
        )}
        <p className="text-sm text-muted">{summary}</p>
      </div>
      {!editing && (
        <Button size="sm" variant="ghost" onClick={() => setStopping(true)}>
          使用停止
        </Button>
      )}
      <ConfirmDialog
        open={stopping}
        title={name}
        confirmLabel="使用停止"
        pending={pending}
        error={error}
        onCancel={() => {
          setStopping(false);
          setError("");
        }}
        onConfirm={() => save({ isActive: false })}
      />
    </li>
  );
}
