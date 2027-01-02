"use client";
import { useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Input, Select, FormField } from "@/components/ui/form";
import { customerTarget, display, valid, type Item, type Stored, type Target } from "./items";
import { saveItems } from "./save";
// One screen can show both.
const titles: Partial<Record<Target, string>> = { customer: "顧客の項目", deal: "案件の項目" };

export function Fields({
  on,
  id,
  fields,
  initial,
  editable,
}: {
  on: Target;
  id: string;
  fields: readonly Item[];
  initial: Stored;
  editable: boolean;
}) {
  const prefix = useId();
  const [values, setValues] = useState(initial);
  const [message, setMessage] = useState("");
  const [pending, start] = useTransition();
  return (
    <section className="mt-6 space-y-3">
      <h2 className="text-[15px] font-bold">{titles[on] ?? "追加の項目"}</h2>
      <form
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          const patch: Record<string, string | boolean | null> = {};
          for (const field of fields) {
            const raw = data.get(field.key);
            if (typeof raw !== "string") return;
            const value = raw === "" ? null : field.type === "check" ? raw === "true" : raw;
            if (value !== null && !valid(field, value)) {
              setMessage(field.label + "を確かめてください");
              return;
            }
            if (value !== (Object.hasOwn(values, field.key) ? values[field.key] : null))
              patch[field.key] = value;
          }
          start(async () => {
            const result = await saveItems(on, id, patch);
            if ("values" in result && result.values) setValues(result.values);
            setMessage(result.error ?? "保存しました");
          });
        }}
      >
        <div className={on === "customer" ? "grid gap-3" : "grid gap-3 sm:grid-cols-2"}>
          {fields.map((field) => {
            const value = Object.hasOwn(values, field.key) ? values[field.key] : undefined;
            const key = prefix + field.key;
            if (!editable)
              return (
                <div key={key}>
                  <p className="text-sm text-muted">{field.label}</p>
                  <p className="break-words">{display(field, value)}</p>
                </div>
              );
            return (
              <FormField key={key} label={field.label} htmlFor={key}>
                {field.type === "select" || field.type === "check" ? (
                  <Select
                    id={key}
                    name={field.key}
                    disabled={pending}
                    defaultValue={String(value ?? "")}
                  >
                    <option value="">—</option>
                    {field.type === "check" ? (
                      <>
                        <option value="true">有</option>
                        <option value="false">無</option>
                      </>
                    ) : (
                      <>
                        {value !== undefined && !valid(field, value) && (
                          <option value={String(value)}>{display(field, value)}</option>
                        )}
                        {field.type === "select" &&
                          field.options.map((option) => <option key={option}>{option}</option>)}
                      </>
                    )}
                  </Select>
                ) : (
                  <Input
                    id={key}
                    name={field.key}
                    disabled={pending}
                    type={field.type === "date" ? "date" : "text"}
                    inputMode={field.type === "number" ? "decimal" : "text"}
                    defaultValue={String(value ?? "")}
                  />
                )}
              </FormField>
            );
          })}
        </div>
        {editable && (
          <Button
            type="submit"
            variant={customerTarget(on) ? "secondary" : "primary"}
            disabled={pending}
          >
            {pending ? "保存中" : "保存する"}
          </Button>
        )}
        {message && <p role="status">{message}</p>}
      </form>
    </section>
  );
}
