"use client";

import { CARD_URL_PREVIEW, CARD_URL_TOKEN, invoiceNumberLabel } from "@niho-finance/ledger";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { FormField, Input, Textarea } from "@/components/ui/form";
import { useToast } from "@/components/ui/toast";
import { formLevelErrors, type ActionError } from "@/lib/action-types";
import { issueInvoiceAction } from "../actions";
import type { InvoiceMailOutcome } from "../_lib/mail";
import type { InvoiceMailDraft } from "../_lib/mail-draft";

function sendMessage(issued: string, outcome: InvoiceMailOutcome): string {
  switch (outcome.status) {
    case "sent":
    case "already_sent":
      return `${issued}を発行し、送付しました`;
    case "logged":
      return `${issued}を発行しました。メールは送っていません。設定の「送信メール」を確認してください`;
    case "retryable":
      return `${issued}を発行しました。メールを送付できませんでした。${outcome.message}`;
    case "processing":
    case "uncertain":
      return `${issued}を発行しました。送付の状態を詳細で確認してください`;
    case "unavailable":
      return `${issued}を発行しました。送付の記録を詳細で確認してください`;
  }
}

const MAIL_FIELDS = ["to", "cc", "subject", "text"];

export function InvoiceIssueReview({
  invoiceId,
  token,
  allowed,
  defaults,
  replyTo,
  attachments,
  children,
}: {
  invoiceId: string;
  token: string;
  allowed: boolean;
  defaults: InvoiceMailDraft;
  replyTo?: string | null;
  attachments: { id: string; filename: string }[];
  children: ReactNode;
}) {
  const id = useId();
  const router = useRouter();
  const toast = useToast();
  const [to, setTo] = useState(defaults.to);
  const [cc, setCc] = useState(defaults.cc ?? "");
  const [subject, setSubject] = useState(defaults.subject);
  const [text, setText] = useState(defaults.text);
  const [error, setError] = useState<ActionError | null>(null);
  const [issued, setIssued] = useState(false);
  const [pending, startTransition] = useTransition();
  const disabled = !allowed || issued || pending;
  const errors = formLevelErrors(error, (field) => MAIL_FIELDS.includes(field));

  function issue(send: boolean) {
    if (disabled) return;
    setError(null);
    startTransition(async () => {
      const result = await issueInvoiceAction(invoiceId, {
        token,
        ...(send
          ? {
              mail: {
                key: crypto.randomUUID(),
                to,
                cc,
                subject,
                text: text.replaceAll(CARD_URL_PREVIEW, CARD_URL_TOKEN),
                attachmentIds: attachments.map(({ id }) => id),
              },
            }
          : {}),
      });
      if (!result.ok) {
        setError(result);
        return;
      }

      setIssued(true);
      const number = invoiceNumberLabel(result.data.number);
      const outcome = result.data.mailOutcome;
      if (outcome) {
        toast(sendMessage(number, outcome), {
          tone: ["sent", "already_sent"].includes(outcome.status) ? "default" : "error",
        });
      } else {
        toast(`${number}を発行しました`);
      }
      router.refresh();
    });
  }

  return (
    <section aria-labelledby={id} className="my-4 rounded-card border border-border p-4">
      <h2 id={id} className="mb-3 text-base font-extrabold">
        発行内容の確認
      </h2>
      <div className="grid min-w-0 gap-4 xl:grid-cols-2">
        <div className="min-w-0">{children}</div>
        <div className="flex min-w-0 flex-col gap-3">
          <h3 className="text-sm font-bold">メール送付</h3>
          {replyTo ? <p className="break-words text-sm">返信先 {replyTo}</p> : null}
          {attachments.length ? (
            <p className="text-sm break-words">
              添付 {attachments.map(({ filename }) => filename).join("、")}
            </p>
          ) : null}
          <FormField
            label="宛先"
            htmlFor={`${id}-to`}
            error={error?.fieldErrors.to}
            help="カンマ・空白区切り"
          >
            <Input
              id={`${id}-to`}
              inputMode="email"
              autoComplete="email"
              value={to}
              maxLength={1280}
              disabled={disabled}
              onChange={(event) => setTo(event.target.value)}
            />
          </FormField>
          <FormField label="CC（任意）" htmlFor={`${id}-cc`} error={error?.fieldErrors.cc}>
            <Input
              id={`${id}-cc`}
              value={cc}
              onChange={(event) => setCc(event.target.value)}
              maxLength={1280}
              disabled={disabled}
            />
          </FormField>
          <FormField label="件名" htmlFor={`${id}-subject`} error={error?.fieldErrors.subject}>
            <Input
              id={`${id}-subject`}
              value={subject}
              maxLength={200}
              disabled={disabled}
              onChange={(event) => setSubject(event.target.value)}
            />
          </FormField>
          <FormField label="本文" htmlFor={`${id}-text`} error={error?.fieldErrors.text}>
            <Textarea
              id={`${id}-text`}
              rows={9}
              value={text.replaceAll(CARD_URL_TOKEN, CARD_URL_PREVIEW)}
              maxLength={5000}
              disabled={disabled}
              onChange={(event) =>
                setText(event.target.value.replaceAll(CARD_URL_PREVIEW, CARD_URL_TOKEN))
              }
            />
          </FormField>
          <p className="text-xs text-muted">添付 · 発行した PDF</p>
          {errors.length ? (
            <p role="alert" className="text-sm text-danger">
              {errors.join(" / ")}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button
              variant="primary"
              className="min-h-11"
              onClick={() => issue(true)}
              disabled={disabled}
            >
              {pending ? "処理中…" : "発行して送付"}
            </Button>
            <Button className="min-h-11" onClick={() => issue(false)} disabled={disabled}>
              発行のみ
            </Button>
          </div>
        </div>
      </div>
    </section>
  );
}
