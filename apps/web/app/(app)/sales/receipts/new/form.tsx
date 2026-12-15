"use client";

import { RECEIPT_PROVISO_MAX } from "@niho-finance/ledger";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { FormField, Input, Textarea } from "@/components/ui/form";
import { useToast } from "@/components/ui/toast";
import { formLevelErrors, type ActionError } from "@/lib/action-types";
import { issueSaleReceiptAction } from "../../../invoices/actions";
import { receiptDetailHref } from "../../receipt-links";

const fields = new Set(["recipientName", "issueDate", "proviso", "note"]);

export function SaleReceiptForm({
  entry,
  list,
  today,
  receivedOn,
  recipient,
  proviso,
  note,
}: {
  entry: string;
  list: string;
  today: string;
  receivedOn: string;
  recipient: string | null;
  proviso: string;
  note: string;
}) {
  const router = useRouter();
  const toast = useToast();
  const [error, setError] = useState<ActionError | null>(null);
  const [pending, startTransition] = useTransition();

  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        startTransition(async () => {
          const result = await issueSaleReceiptAction(entry, Object.fromEntries(form));
          if (!result.ok) {
            setError(result);
            return;
          }
          toast(
            result.data.pdfDocumentId
              ? `領収書 ${result.data.number} を発行しました`
              : `領収書 ${result.data.number} を発行しました。PDF は証憑に保存できませんでした`,
          );
          router.replace(receiptDetailHref(result.data.id, list));
        });
      }}
    >
      {formLevelErrors(error, (field) => fields.has(field)).map((message) => (
        <p key={message} role="alert" className="text-sm text-danger">
          {message}
        </p>
      ))}
      <FormField label="宛名" htmlFor="recipientName" error={error?.fieldErrors.recipientName}>
        {recipient ? (
          <Input id="recipientName" value={recipient} readOnly />
        ) : (
          <Input
            id="recipientName"
            name="recipientName"
            maxLength={160}
            placeholder="空欄なら上様"
          />
        )}
      </FormField>
      <FormField label="発行日" htmlFor="issueDate" error={error?.fieldErrors.issueDate}>
        <Input
          id="issueDate"
          name="issueDate"
          type="date"
          defaultValue={today}
          min={receivedOn}
          max={today}
          required
        />
      </FormField>
      <FormField label="但し書き" htmlFor="proviso" error={error?.fieldErrors.proviso}>
        <Textarea
          id="proviso"
          name="proviso"
          defaultValue={proviso}
          maxLength={RECEIPT_PROVISO_MAX}
          rows={2}
        />
      </FormField>
      <FormField label="備考" htmlFor="note" error={error?.fieldErrors.note}>
        <Textarea id="note" name="note" defaultValue={note} maxLength={1000} rows={2} />
      </FormField>
      <div>
        <Button type="submit" variant="primary" disabled={pending}>
          {pending ? "発行中…" : "発行"}
        </Button>
      </div>
    </form>
  );
}
