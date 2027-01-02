import type { ReactNode } from "react";
import { formatAmountDisplay as yen } from "@/lib/format";
import { Table, TableRow } from "@/components/ui/table";
import { FormField, Input } from "@/components/ui/form";

const columns = "minmax(0,1fr) 9rem 15rem";
export function Field({
  name,
  label,
  value = "",
  type = "text",
  required = false,
  max,
  error,
}: {
  name: string;
  label: string;
  value?: string;
  type?: string;
  required?: boolean;
  max?: string;
  error?: string | undefined;
}) {
  return (
    <FormField label={label} htmlFor={name} required={required} error={error}>
      <Input
        name={name}
        id={name}
        type={type}
        required={required}
        max={max}
        defaultValue={value}
        className="min-h-11"
        aria-describedby={error ? name + "-error" : undefined}
        aria-invalid={!!error}
        inputMode={
          name === "rate"
            ? "decimal"
            : type === "text" && name.toLowerCase().includes("amount")
              ? "numeric"
              : undefined
        }
      />
    </FormField>
  );
}
export function Section({
  title,
  total,
  actions,
  summary,
  children,
}: {
  title: string;
  total?: bigint | null;
  actions: ReactNode;
  summary?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section id={title} className="grid min-w-0 gap-2 scroll-mt-16">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-bold [overflow-wrap:anywhere]">
          {title}
          {total !== null && total !== undefined && (total !== 0n || summary) && (
            <span className="ml-3 num">{yen(total)} 円</span>
          )}
        </h2>
        <div className="flex min-w-0 max-w-full flex-wrap gap-2">{actions}</div>
      </div>
      {summary}
      <Table label={title + "（円）"}>{children}</Table>
    </section>
  );
}
export function Line({
  title,
  value,
  children,
}: {
  title: ReactNode;
  value: ReactNode;
  children?: ReactNode;
}) {
  return (
    <TableRow columns={columns} mobileColumns="minmax(0,1fr) minmax(0,42%)">
      <div className="min-w-0 [overflow-wrap:anywhere]">{title}</div>
      <div className="min-w-0 num text-right [overflow-wrap:anywhere]">{value}</div>
      <div className="flex min-w-0 flex-wrap justify-end gap-2 max-md:col-span-2">{children}</div>
    </TableRow>
  );
}
