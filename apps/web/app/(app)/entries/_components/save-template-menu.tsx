"use client";

import { formatYen } from "@niho-finance/ledger";
import { useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox, FormField, Input } from "@/components/ui/form";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { RowMenu } from "../../statements/_components/row-menu";
import { saveEntryTemplateAction } from "../actions";

export function SaveTemplateMenu({
  entryId,
  description,
  lines,
}: {
  entryId: string;
  description: string;
  lines: { label: string; amount: string }[];
}) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();
  const toast = useToast();
  const id = useId();
  const label = "テンプレートに保存";
  return (
    <>
      <RowMenu
        label="取引の操作"
        items={[
          lines.length >= 2 && lines.length <= 20
            ? {
                label,
                onSelect: () => {
                  setError("");
                  setOpen(true);
                },
              }
            : { label, disabled: true, note: "2〜20 行" },
        ]}
      />
      <Sheet
        title={label}
        open={open}
        onClose={() => {
          if (!pending) setOpen(false);
        }}
        footer={
          <Button type="submit" form={id} variant="primary" disabled={pending}>
            保存する
          </Button>
        }
      >
        <form
          id={id}
          className="grid min-w-0 gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            startTransition(async () => {
              const result = await saveEntryTemplateAction(entryId, {
                name: data.get("name"),
                amounts: lines.map((_, index) => data.has(String(index))),
              });
              if (!result.ok) {
                setError(result.fieldErrors.name ?? result.error);
                return;
              }
              setOpen(false);
              toast("テンプレートに保存しました");
            });
          }}
        >
          <FormField label="名前" htmlFor={`${id}-name`} required error={error}>
            <Input
              id={`${id}-name`}
              name="name"
              defaultValue={description.slice(0, 60)}
              required
              maxLength={60}
            />
          </FormField>
          {lines.map((line, index) => (
            <div key={index} className="grid min-w-0 gap-1 border-b border-border pb-2">
              <span className="wrap-anywhere text-sm">
                {line.label} {formatYen(BigInt(line.amount))} 円
              </span>
              <Checkbox
                name={String(index)}
                label="金額も保存"
                aria-label={`${index + 1} 行目の金額も保存`}
              />
            </div>
          ))}
        </form>
      </Sheet>
    </>
  );
}
