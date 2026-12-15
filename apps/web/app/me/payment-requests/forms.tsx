"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { FormField, Input, Select, Textarea } from "@/components/ui/form";
import {
  decidePaymentRequestAction,
  savePaymentRequestAction,
  uploadPaymentRequestInvoiceAction,
} from "./actions";

function ErrorMessage({ message }: { message: string }) {
  const link = message.match(/ (\/me\/payment-requests\/[A-Z0-9]+)$/);
  return message ? (
    <p role="alert" className="break-words text-sm text-danger">
      {link ? (
        <>
          {message.slice(0, link.index)}{" "}
          <Link href={link[1]!} className="underline">
            依頼を開く
          </Link>
        </>
      ) : (
        message
      )}
    </p>
  ) : null;
}

export function PaymentInvoiceUpload() {
  const id = useId();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState("");
  return (
    <form
      className="grid max-w-lg gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        const values = new FormData(event.currentTarget);
        startTransition(async () => {
          const result = await uploadPaymentRequestInvoiceAction(values);
          if (!result.ok) setMessage(result.error);
          else
            router.push(
              `/me/payment-requests/${result.data.id}${result.data.manual ? "?read=manual" : ""}`,
            );
        });
      }}
    >
      <FormField label="請求書（写真・PDF）" htmlFor={id} required>
        <Input
          id={id}
          name="invoice"
          type="file"
          accept="application/pdf,image/*"
          className="max-w-full"
          required
        />
      </FormField>
      <ErrorMessage message={message} />
      <div>
        <Button type="submit" disabled={pending}>
          {pending ? "請求書を読み取り中…" : "請求書を添える"}
        </Button>
      </div>
    </form>
  );
}

type Option = { id: string; name: string };
type Values = {
  partnerId: string;
  partnerName: string;
  invoiceNumber: string;
  invoiceDate: string;
  dueDate: string;
  amount: string;
  taxCategoryCode: string;
  description: string;
};

export function PaymentRequestEdit({
  id,
  values,
  partners,
  taxes,
  today,
}: {
  id: string;
  values: Values;
  partners: Option[];
  taxes: Option[];
  today: string;
}) {
  const key = useId();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState("");
  return (
    <form
      className="grid max-w-xl gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        const submitter = (event.nativeEvent as SubmitEvent).submitter;
        const submit = submitter?.getAttribute("value") === "submit";
        const form = new FormData(event.currentTarget);
        startTransition(async () => {
          const result = await savePaymentRequestAction(id, submit, form);
          if (!result.ok) setMessage(result.error);
          else if (submit) router.push("/me/expenses");
          else setMessage("");
        });
      }}
    >
      <FormField
        label="取引先"
        htmlFor={`${key}-partner`}
        required
        help={
          !values.partnerId && values.partnerName
            ? `読み取った取引先 · ${values.partnerName}`
            : null
        }
      >
        <Select id={`${key}-partner`} name="partnerId" defaultValue={values.partnerId} required>
          <option value="">取引先を選ぶ</option>
          {partners.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </Select>
      </FormField>
      <FormField label="請求書番号" htmlFor={`${key}-invoice`}>
        <Input
          id={`${key}-invoice`}
          name="invoiceNumber"
          defaultValue={values.invoiceNumber}
          maxLength={100}
        />
      </FormField>
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField label="受領日" htmlFor={`${key}-date`} required>
          <Input
            id={`${key}-date`}
            type="date"
            name="invoiceDate"
            defaultValue={values.invoiceDate}
            max={today}
            required
          />
        </FormField>
        <FormField label="支払期日" htmlFor={`${key}-due`}>
          <Input id={`${key}-due`} type="date" name="dueDate" defaultValue={values.dueDate} />
        </FormField>
        <FormField label="請求額（円）" htmlFor={`${key}-amount`} required>
          <Input
            id={`${key}-amount`}
            name="amount"
            inputMode="numeric"
            defaultValue={values.amount}
            required
          />
        </FormField>
        <FormField label="消費税の区分" htmlFor={`${key}-tax`}>
          <Select
            id={`${key}-tax`}
            name="taxCategoryCode"
            defaultValue={values.taxCategoryCode}
            className="w-full"
          >
            <option value="">取引先の既定を使う</option>
            {taxes.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </Select>
        </FormField>
      </div>
      <FormField label="支払の内容" htmlFor={`${key}-description`} required>
        <Textarea
          id={`${key}-description`}
          name="description"
          defaultValue={values.description}
          required
          maxLength={200}
        />
      </FormField>
      <ErrorMessage message={message} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" value="submit" disabled={pending}>
          支払依頼を申請する
        </Button>
        <Button type="submit" value="draft" variant="secondary" disabled={pending}>
          下書きを保存
        </Button>
      </div>
    </form>
  );
}

export function PaymentRequestDecision({
  id,
  approver,
  canCancel,
}: {
  id: string;
  approver: boolean;
  canCancel: boolean;
}) {
  const key = useId();
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState("");
  const [reason, setReason] = useState("");
  const run = (command: string) => {
    startTransition(async () => {
      const result = await decidePaymentRequestAction(id, command, reason);
      setMessage(result.ok ? "" : result.error);
      if (result.ok) setReason("");
    });
  };
  return (
    <section className="mt-5 grid max-w-lg gap-3 border-t border-border pt-4">
      <FormField label="差戻し・却下・取消の理由" htmlFor={key}>
        <Input
          id={key}
          value={reason}
          maxLength={500}
          onChange={(event) => setReason(event.currentTarget.value)}
        />
      </FormField>
      <ErrorMessage message={message} />
      <div className="flex flex-wrap gap-2">
        {approver ? (
          <>
            <Button size="sm" disabled={pending} onClick={() => run("approve")}>
              承認する
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={pending || !reason.trim()}
              onClick={() => run("return")}
            >
              差し戻す
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={pending || !reason.trim()}
              onClick={() => run("reject")}
            >
              却下する
            </Button>
          </>
        ) : null}
        {canCancel ? (
          <Button
            size="sm"
            variant="secondary"
            disabled={pending || !reason.trim()}
            onClick={() => run("void")}
          >
            取り消す
          </Button>
        ) : null}
      </div>
    </section>
  );
}
