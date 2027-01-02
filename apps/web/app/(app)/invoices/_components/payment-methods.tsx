"use client";

import type { InvoiceFormOptions } from "@niho-finance/db";
import { useId, useState } from "react";
import { Switch } from "@/components/ui/switch";

const methods = [
  ["bank_transfer", "口座振込"],
  ["card", "カード決済"],
  ["direct_debit", "口座振替"],
] as const;
type Method = (typeof methods)[number][0];
export const requiredPaymentMethod = "お支払い方法を 1 つ以上選んでください";

export function initialPaymentMethods(
  initial: { paymentMethods?: Method[]; paymentMethod?: string },
  options: Pick<InvoiceFormOptions, "paymentMethods" | "cardPaymentAvailable">,
  existing: boolean,
): Method[] {
  if (initial.paymentMethods?.length) return initial.paymentMethods;
  if (existing)
    return [initial.paymentMethod === "direct_debit" ? "direct_debit" : "bank_transfer"];
  const defaults = options.paymentMethods?.filter(
    (method) => method !== "card" || options.cardPaymentAvailable,
  );
  return defaults?.length ? defaults : ["bank_transfer"];
}

export function PaymentMethods({
  value,
  onChange,
  cardAvailable,
  settings = false,
  showCard = cardAvailable,
  error,
}: {
  value: Method[];
  onChange: (methods: Method[]) => void;
  cardAvailable: boolean;
  settings?: boolean;
  showCard?: boolean;
  error?: string | undefined;
}) {
  const id = useId();
  // カード決済が使えなくなった後の下書きでも、オンだった物は切れるようにする。
  const [hadCard] = useState(value.includes("card"));
  const visible = methods.filter(([key]) => key !== "card" || showCard || hadCard);
  const message = value.length ? error : requiredPaymentMethod;
  return (
    <fieldset className="min-w-0 sm:col-span-full">
      <legend className="text-sm font-bold">{settings ? "初めの状態" : "お支払い方法"}</legend>
      <div className="flex flex-wrap gap-x-6">
        {visible.map(([key, label]) => {
          return (
            <label
              key={key}
              className="flex min-h-11 cursor-pointer items-center gap-3 pr-1 text-sm font-bold"
            >
              {label}
              <Switch
                label={label}
                checked={value.includes(key)}
                disabled={key === "card" && !cardAvailable && !value.includes("card")}
                describedBy={message ? id : undefined}
                className="after:absolute after:-inset-y-2.5 after:-inset-x-1"
                onCheckedChange={(enabled) => {
                  const changed = enabled ? [...value, key] : value.filter((item) => item !== key);
                  onChange(
                    methods.map(([method]) => method).filter((method) => changed.includes(method)),
                  );
                }}
              />
            </label>
          );
        })}
      </div>
      {message ? (
        <p id={id} role="alert" className="text-sm text-danger">
          {message}
        </p>
      ) : null}
    </fieldset>
  );
}
