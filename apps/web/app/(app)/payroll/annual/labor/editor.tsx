"use client";

import { useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox, FormField, Input } from "@/components/ui/form";
import { Sheet } from "@/components/ui/sheet";
import { saveLaborRosterAction, saveWagePeriodAction } from "./actions";

type Field = {
  name: string;
  label: string;
  value?: string;
  type?: "date" | "number";
  required?: boolean;
};

export function LaborEditor({
  id,
  month,
  fields,
  requested,
}: {
  id: string;
  month?: string;
  fields: Field[];
  requested?: boolean;
}) {
  const key = useId();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const title = month ? "賃金計算期間・勤怠" : "名簿の項目";
  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}>
        {title}を編集
      </Button>
      <Sheet open={open} onClose={() => setOpen(false)} title={title}>
        <form
          className="grid gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            const values = new FormData(event.currentTarget);
            start(async () => {
              const result = await (month
                ? saveWagePeriodAction(id, month, values)
                : saveLaborRosterAction(id, values));
              if (result.ok) {
                setError("");
                setOpen(false);
              } else setError(result.error);
            });
          }}
        >
          {fields.map(({ name, label, value, type, required }) => (
            <FormField key={name} label={label} htmlFor={`${key}-${name}`} required={required}>
              <Input
                id={`${key}-${name}`}
                name={name}
                type={type ?? "text"}
                defaultValue={value ?? ""}
                required={required}
                {...(type === "number" ? { min: 0 } : {})}
              />
            </FormField>
          ))}
          {!month ? (
            <Checkbox
              name="separationRequested"
              value="true"
              defaultChecked={requested ?? false}
              label="離職票の交付を希望"
            />
          ) : null}
          {error ? (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          ) : null}
          <div>
            <Button type="submit" disabled={pending} variant="primary">
              保存
            </Button>
          </div>
        </form>
      </Sheet>
    </>
  );
}
