"use client";

import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Button, ButtonLink } from "@/components/ui/button";
import { FormField, Input, Textarea } from "@/components/ui/form";
import { useToast } from "@/components/ui/toast";
import type { ActionError } from "@/lib/action-types";
import type { InvoiceMailOutcome } from "../../invoices/_lib/mail";
import type { InvoiceMailDraft } from "../../invoices/_lib/mail-draft";
import { scheduleSaleMailAction, sendSaleMailAction } from "./actions";

export interface SaleMailReviewRow {
  id: string;
  receipt?: boolean;
  retryId?: string;
  pdfHref?: string;
  schedule?: { id: string; at: string };
  label: string;
  detailHref: string | null;
  mail:
    | (InvoiceMailDraft & {
        filename: string;
        pdfDocumentId: string | null;
        attachments: { id: string; filename: string }[];
      })
    | null;
  outcome: InvoiceMailOutcome | null;
}

type Result =
  InvoiceMailOutcome | { status: "sending" } | { status: "invalid"; error: ActionError };

function resultLabel(result: Result): string {
  switch (result.status) {
    case "sending":
      return "送付中";
    case "sent":
      return "送付しました";
    case "already_sent":
      return "送付済み";
    case "processing":
      return "送付処理中";
    case "uncertain":
      return result.message ?? "結果確認中。詳細で送付結果を確認してください";
    case "unavailable":
      return "一覧を読み込み直して書類の状態を確認してください";
    case "logged":
      return "メールは送っていません。設定の「送信メール」を確認してください";
    case "retryable":
      return result.message;
    case "invalid":
      return result.error.error;
  }
}

export function SendReview({
  rows,
  replyTo,
  back,
  startScheduled = false,
}: {
  rows: SaleMailReviewRow[];
  replyTo?: string | null;
  back: string;
  startScheduled?: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const [results, setResults] = useState<Record<string, Result>>({});
  const [pending, startTransition] = useTransition();
  const [schedule, setSchedule] = useState(
    startScheduled || rows.some((row) => Boolean(row.schedule)),
  );
  const [scheduleError, setScheduleError] = useState("");
  const eligible = rows.filter((row) => {
    const result = results[row.id] ?? row.outcome;
    return (
      row.mail &&
      (schedule || !row.schedule) &&
      (!result || ["retryable", "invalid", "logged"].includes(result.status))
    );
  });
  const existingAt = rows.length === 1 ? rows[0]?.schedule?.at : undefined;

  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const form = new FormData(event.currentTarget);
    const inputs = eligible.flatMap((row) =>
      row.mail
        ? [
            {
              id: row.id,
              receipt: row.receipt,
              retryId: row.retryId,
              key: crypto.randomUUID(),
              scheduleId: row.schedule?.id,
              pdfDocumentId: row.mail.pdfDocumentId,
              attachmentIds: row.mail.attachments.map(({ id }) => id),
              mail: {
                to: form.get(`${row.id}-to`),
                cc: form.get(`${row.id}-cc`),
                subject: form.get(`${row.id}-subject`),
                text: form.get(`${row.id}-text`),
              },
            },
          ]
        : [],
    );
    startTransition(async () => {
      if (schedule) {
        setScheduleError("");
        const result = await scheduleSaleMailAction({
          scheduledAt: form.get("scheduledAt"),
          rows: inputs,
        });
        if (!result.ok) {
          setScheduleError(result.error);
          return;
        }
        toast(`${result.data.count} 件の送付を予約しました`);
        router.push(back);
        router.refresh();
        return;
      }
      for (const input of inputs) {
        setResults((state) => ({ ...state, [input.id]: { status: "sending" } }));
        try {
          const result = await sendSaleMailAction(input);
          setResults((state) => ({
            ...state,
            [input.id]: result.ok ? result.data : { status: "invalid", error: result },
          }));
        } catch {
          setResults((state) => ({ ...state, [input.id]: { status: "uncertain" } }));
        }
      }
    });
  }

  return (
    <form onSubmit={send} noValidate>
      {rows.some((row) => row.mail && !row.retryId) ? (
        <fieldset
          className="mb-4 flex flex-wrap items-end gap-4 rounded-card border border-border p-3"
          disabled={pending}
        >
          <legend className="px-1 text-sm font-bold">送付する日時</legend>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="radio"
              name="timing"
              checked={!schedule}
              onChange={() => setSchedule(false)}
              disabled={rows.every((row) => Boolean(row.schedule))}
            />
            今すぐ送る
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="radio"
              name="timing"
              checked={schedule}
              onChange={() => setSchedule(true)}
            />
            日時を決めて送る
          </label>
          {schedule ? (
            <FormField
              label="送付日時（日本時間）"
              htmlFor="scheduledAt"
              help="30 分刻みで 30 日先まで"
            >
              <Input
                id="scheduledAt"
                name="scheduledAt"
                type="datetime-local"
                step={1800}
                defaultValue={existingAt}
                required
              />
            </FormField>
          ) : null}
          {scheduleError ? (
            <p role="alert" className="text-sm text-danger">
              {scheduleError}
            </p>
          ) : null}
        </fieldset>
      ) : null}
      <div className="space-y-3">
        {rows.map((row) => {
          const result = results[row.id] ?? row.outcome;
          const editable = eligible.includes(row);
          const errors = result?.status === "invalid" ? result.error.fieldErrors : {};
          return (
            <section
              key={row.id}
              className="rounded-card border border-border p-4"
              aria-label={row.label}
            >
              <h2 className="font-bold break-words">{row.label}</h2>
              {row.mail ? (
                <a
                  href={row.pdfHref ?? `/invoices/${row.id}/pdf`}
                  target="_blank"
                  rel="noopener"
                  className="my-2 block text-sm font-bold break-words text-primary-ink underline underline-offset-4"
                >
                  PDF を確認 · {row.mail.filename}
                </a>
              ) : null}
              {row.mail?.attachments.length ? (
                <p className="mb-2 text-sm break-words">
                  添付 {row.mail.attachments.map(({ filename }) => filename).join("、")}
                </p>
              ) : null}
              {row.mail ? (
                <fieldset
                  disabled={pending || !editable}
                  className="grid grid-cols-1 gap-3 sm:grid-cols-2"
                >
                  {replyTo ? (
                    <p className="break-words text-sm sm:col-span-2">返信先 {replyTo}</p>
                  ) : null}
                  <FormField
                    label="宛先"
                    htmlFor={`${row.id}-to`}
                    required
                    error={errors["mail.to"]}
                  >
                    <Input
                      autoFocus={Boolean(row.retryId)}
                      className="min-h-11"
                      name={`${row.id}-to`}
                      id={`${row.id}-to`}
                      defaultValue={row.mail.to}
                      maxLength={1280}
                    />
                  </FormField>
                  <FormField label="CC（任意）" htmlFor={`${row.id}-cc`} error={errors["mail.cc"]}>
                    <Input
                      name={`${row.id}-cc`}
                      id={`${row.id}-cc`}
                      defaultValue={row.mail.cc ?? ""}
                      maxLength={1280}
                    />
                  </FormField>
                  <FormField
                    label="件名"
                    htmlFor={`${row.id}-subject`}
                    required
                    error={errors["mail.subject"]}
                  >
                    <Input
                      name={`${row.id}-subject`}
                      id={`${row.id}-subject`}
                      defaultValue={row.mail.subject}
                      maxLength={200}
                    />
                  </FormField>
                  <div className="sm:col-span-2">
                    <FormField
                      label="本文"
                      htmlFor={`${row.id}-text`}
                      required
                      error={errors["mail.text"]}
                    >
                      <Textarea
                        name={`${row.id}-text`}
                        id={`${row.id}-text`}
                        defaultValue={row.mail.text}
                        rows={8}
                        maxLength={5000}
                      />
                    </FormField>
                  </div>
                </fieldset>
              ) : null}
              {result ? (
                <p role="status" className="mt-2 text-sm font-bold">
                  {resultLabel(result)}
                </p>
              ) : null}
              {result && row.detailHref ? (
                <ButtonLink href={row.detailHref} size="sm" variant="ghost">
                  詳細を開く
                </ButtonLink>
              ) : null}
            </section>
          );
        })}
      </div>
      <div className="sticky bottom-16 mt-4 flex flex-wrap gap-2 border-t border-border bg-surface py-3 md:bottom-0">
        {eligible.length || pending ? (
          <Button type="submit" variant="primary" disabled={pending}>
            {pending
              ? schedule
                ? "予約しています"
                : "送付しています"
              : `${eligible.length} 件を${schedule ? "予約" : "送付"}`}
          </Button>
        ) : null}
        <ButtonLink href={back} variant="ghost">
          戻る
        </ButtonLink>
      </div>
    </form>
  );
}
