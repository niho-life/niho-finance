"use client";

import type { InvoiceDocType } from "@niho-finance/ledger";
import { useId } from "react";
import { FormField, Input, Select } from "@/components/ui/form";

type PaymentMethod = "" | "bank_transfer" | "direct_debit" | "card" | "cash";

export interface DeliveryFieldValues {
  issueDate: string;
  deliveryDate?: string | null;
  deliveryDeadline?: string | null;
  deliveryPlace?: string | null;
  paymentMethod?: PaymentMethod | null;
}

type Field = Exclude<keyof DeliveryFieldValues, "issueDate">;

export function DeliveryFields({
  type,
  values,
  change,
  error,
}: {
  type: InvoiceDocType;
  values: DeliveryFieldValues;
  change?: (patch: Partial<DeliveryFieldValues>) => void;
  error?: (field: Field) => string | null | undefined;
}) {
  const id = useId();
  const date = (field: "deliveryDate" | "deliveryDeadline", label: string, value: string) => (
    <FormField label={label} htmlFor={`${id}-${field}`} error={error?.(field) ?? undefined}>
      <Input
        id={`${id}-${field}`}
        name={field}
        type="date"
        min={field === "deliveryDeadline" ? values.issueDate : undefined}
        {...(change
          ? { value, onChange: (event) => change({ [field]: event.currentTarget.value }) }
          : { defaultValue: value })}
      />
    </FormField>
  );

  return (
    <>
      {type === "delivery"
        ? date("deliveryDate", "納品日", values.deliveryDate || values.issueDate)
        : null}
      {type === "purchase_order" || type === "quote" ? (
        <>
          {date("deliveryDeadline", "納品期限", values.deliveryDeadline ?? "")}
          <FormField
            label="納品場所"
            htmlFor={`${id}-place`}
            error={error?.("deliveryPlace") ?? undefined}
          >
            <Input
              id={`${id}-place`}
              name="deliveryPlace"
              maxLength={200}
              {...(change
                ? {
                    value: values.deliveryPlace ?? "",
                    onChange: (event) => change({ deliveryPlace: event.currentTarget.value }),
                  }
                : { defaultValue: values.deliveryPlace ?? "" })}
            />
          </FormField>
        </>
      ) : null}
      {type !== "delivery" && type !== "invoice" ? (
        <FormField
          label="お支払方法（書類に記載）"
          htmlFor={`${id}-method`}
          error={error?.("paymentMethod") ?? undefined}
        >
          <Select
            id={`${id}-method`}
            name="paymentMethod"
            {...(change
              ? {
                  value: values.paymentMethod ?? "",
                  onChange: (event) =>
                    change({ paymentMethod: event.currentTarget.value as PaymentMethod }),
                }
              : { defaultValue: values.paymentMethod ?? "" })}
          >
            <option value="">記載しない</option>
            <option value="bank_transfer">銀行振込</option>
            <option value="direct_debit">口座振替</option>
            <option value="card">カード</option>
            {type === "purchase_order" ? <option value="cash">現金</option> : null}
          </Select>
        </FormField>
      ) : null}
    </>
  );
}
