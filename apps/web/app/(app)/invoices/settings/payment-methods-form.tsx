"use client";

import type { InvoiceFormOptions } from "@niho-finance/db";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { PaymentMethods } from "../_components/payment-methods";
import { savePaymentMethodsAction } from "../actions";

export function PaymentMethodsForm({
  methods,
  cardAvailable,
  books,
}: {
  methods: NonNullable<InvoiceFormOptions["paymentMethods"]>;
  cardAvailable: boolean;
  books: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState("");
  const [value, setValue] = useState(methods);
  return (
    <form
      className="min-w-0"
      onSubmit={(event) => {
        event.preventDefault();
        if (!value.length || pending) return;
        startTransition(async () => {
          const result = await savePaymentMethodsAction(value);
          if (!result.ok) {
            setError(result.fieldErrors.paymentMethods ?? result.error);
            return;
          }
          setError("");
          toast("保存しました");
          router.refresh();
        });
      }}
    >
      <PaymentMethods
        settings
        showCard={books}
        value={value}
        cardAvailable={cardAvailable}
        error={error}
        onChange={(selected) => {
          setValue(selected);
          setError("");
        }}
      />
      <div className="mt-2 flex justify-end">
        <Button
          className="min-h-11"
          type="submit"
          variant="secondary"
          disabled={pending || !value.length || value.join() === methods.join()}
        >
          {pending ? "保存中…" : "保存"}
        </Button>
      </div>
    </form>
  );
}
