"use client";

import { useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { FormField, Input, Select } from "@/components/ui/form";

type Choice = { value: string | number; label: string };
type Column =
  | { label: string; type?: "text" | "date" | "money" | "number"; optional?: boolean }
  | { label: string; choices: readonly Choice[]; optional?: boolean };

export function FilingTable({
  name,
  label,
  columns,
  rows,
}: {
  name: string;
  label: string;
  columns: readonly Column[];
  rows: readonly (readonly (string | number)[])[];
}) {
  const id = useId();
  const sequence = useRef(rows.length);
  const [entries, setEntries] = useState(() => rows.map((values, key) => ({ key, values })));

  return (
    <fieldset className="min-w-0 space-y-2">
      <legend className="text-sm font-bold">{label}</legend>
      {entries.map(({ key, values }, index) => (
        <div key={key} className="grid gap-2 rounded-card border border-border p-3">
          <div className="grid gap-2 sm:grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))]">
            {columns.map((column, position) => {
              const inputId = `${id}-${key}-${position}`;
              const field = `${name}.${index}.${position}`;
              const value = String(values[position] ?? "");
              return (
                <FormField key={inputId} label={column.label} htmlFor={inputId}>
                  {"choices" in column ? (
                    <Select
                      id={inputId}
                      name={field}
                      defaultValue={value}
                      required={!column.optional}
                    >
                      <option value="">選んでください</option>
                      {value && !column.choices.some((item) => String(item.value) === value) ? (
                        <option value={value}>保存済みの値（{value}）</option>
                      ) : null}
                      {column.choices.map((choice) => (
                        <option key={choice.value} value={choice.value}>
                          {choice.label}
                        </option>
                      ))}
                    </Select>
                  ) : (
                    <Input
                      id={inputId}
                      name={field}
                      defaultValue={value}
                      required={!column.optional}
                      type={column.type === "date" ? "date" : "text"}
                      inputMode={
                        column.type === "number" || column.type === "money" ? "numeric" : undefined
                      }
                    />
                  )}
                </FormField>
              );
            })}
          </div>
          <div className="flex justify-end">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-label={`${label}の${index + 1}行目を削除`}
              onClick={() => setEntries((current) => current.filter((row) => row.key !== key))}
            >
              行を削除
            </Button>
          </div>
        </div>
      ))}
      <Button
        type="button"
        size="sm"
        variant="secondary"
        aria-label={`${label}に明細を追加`}
        onClick={() => {
          const key = sequence.current++;
          setEntries((current) => [...current, { key, values: [] }]);
        }}
      >
        明細を追加
      </Button>
    </fieldset>
  );
}
