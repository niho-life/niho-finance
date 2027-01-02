import { z } from "zod";
export const targets = ["partner", "invoice", "payable", "entry", "customer", "deal"] as const;
export type Target = (typeof targets)[number];
export function customerTarget(on: Target) {
  return on === "customer" || on === "deal";
}
export type Item = { key: string; label: string; required?: never } & (
  { type: "text" | "number" | "date" | "check" } | { type: "select"; options: readonly string[] }
);
export type Items = Partial<Record<Target, readonly Item[]>>;
export type Stored = Record<string, string | boolean>;
export function validateItems(items: Items) {
  for (const [on, fields] of Object.entries(items)) {
    const keys = new Set<string>();
    if (!targets.some((t) => t === on) || fields.length > 30)
      throw new TypeError("Invalid own items");
    for (const field of fields) {
      if (
        !/^[a-z][a-zA-Z0-9]*$/.test(field.key) ||
        keys.has(field.key) ||
        !field.label.trim() ||
        "required" in field ||
        !["text", "number", "date", "check", "select"].includes(field.type) ||
        (field.type === "select" &&
          (!field.options.length ||
            new Set(field.options).size !== field.options.length ||
            field.options.some((o) => !o.trim())))
      )
        throw new TypeError("Invalid own item");
      keys.add(field.key);
    }
  }
}
export function valid(field: Item, value: unknown) {
  if (field.type === "check") return typeof value === "boolean";
  if (typeof value !== "string" || /\0|\p{Surrogate}/u.test(value)) return false;
  switch (field.type) {
    case "text":
      return [...value].length <= 500;
    case "number":
      return /^-?[0-9]{1,15}(?:\.[0-9]{1,6})?$/.test(value);
    case "date":
      return z.iso.date().safeParse(value).success;
    case "select":
      return field.options.includes(value);
  }
}
export function display(field: Item, value: Stored[string] | undefined) {
  if (value === undefined) return "—";
  if (field.type === "check") return value ? "有" : "無";
  if (field.type === "select" && !valid(field, value)) return value + "（選択肢にない値）";
  return String(value);
}
