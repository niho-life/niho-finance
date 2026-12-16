"use client";

import type { getPayrollDeliveryPlan, PayrollDeliveryKind } from "@niho-finance/db";
import { useId, useState, useTransition } from "react";
import { Button, buttonClass } from "@/components/ui/button";
import { FormField, Input } from "@/components/ui/form";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { formatDateTime } from "@/lib/format";
import type { ActionResult } from "@/lib/action-types";
import {
  publishDeliveryAction,
  recordHandoffAction,
  remindDeliveryAction,
  revokeDeliveryAction,
  undoHandoffAction,
} from "./delivery-actions";

const dateLabel = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  hourCycle: "h23",
});
const handoffDateLabel = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  year: "numeric",
  month: "long",
  day: "numeric",
});
const todayDateLabel = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Tokyo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const todayInTokyo = (date: Date) => todayDateLabel.format(date);

export function DeliveryControls({
  kind,
  sourceId,
  plan,
}: {
  kind: PayrollDeliveryKind;
  sourceId: string;
  plan: NonNullable<Awaited<ReturnType<typeof getPayrollDeliveryPlan>>>;
}) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<"publication" | "revoke" | null>(null);
  const [at, setAt] = useState(plan.plannedAt);
  const [handoffDates, setHandoffDates] = useState<Record<string, string>>({});
  const toast = useToast();
  const dateId = useId();
  const now = new Date();
  const source = { kind, sourceId };
  const available = plan.recipients.filter(({ availableAt }) => availableAt && availableAt <= now);
  const electronic = available.filter(({ electronic }) => electronic);
  const unread = electronic.filter(({ seenAt }) => !seenAt);
  const paper = available.filter(
    ({ electronic, handedAt, seenAt }) => !electronic && !handedAt && !seenAt,
  );
  const handed = plan.recipients.filter(({ electronic, handedAt }) => !electronic && handedAt);
  const scheduled = plan.recipients.find(
    ({ availableAt }) => availableAt && availableAt > now,
  )?.availableAt;
  const unassigned = plan.recipients.filter(({ availableAt }) => !availableAt || availableAt > now);
  const eligible = unassigned.filter((recipient) => recipient.eligible).length;
  const selected = new Date(`${at}+09:00`);

  function apply(work: () => Promise<ActionResult<null>>, message: string) {
    start(async () => {
      const result = await work();
      setError(result.ok ? null : result.error);
      if (result.ok) {
        toast(message);
        setOpen(null);
      }
    });
  }

  function pdfHref(employeeId: string) {
    if (kind === "withholding") return `/payroll/statements/${sourceId}/${employeeId}/slip/pdf`;
    return `/payroll/${kind === "monthly" ? "runs" : "bonus"}/${sourceId}/payslips/${employeeId}/pdf`;
  }
  const publicationLabel = kind === "withholding" ? "源泉徴収票を公開" : "明細を公開する";

  return (
    <section
      aria-label="公開と交付"
      className={
        kind === "monthly"
          ? "space-y-3"
          : "mb-5 space-y-3 rounded-card border border-border bg-surface p-4"
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-bold">
          {available.length > 0
            ? `公開済み · ${electronic.length} 人中 ${electronic.length - unread.length} 人が確認 · 未読 ${unread.length} 人`
            : scheduled
              ? `${formatDateTime(scheduled)} に公開予定`
              : "公開前"}
        </p>
        {unassigned.length > 0 ? (
          <Button
            variant="primary"
            onClick={() => {
              setError(null);
              setOpen("publication");
            }}
          >
            {scheduled ? "公開日時を変更" : publicationLabel}
          </Button>
        ) : null}
      </div>
      {error && !open ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      {unread.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2 text-sm text-muted">
          <p className="min-w-0 break-words">{unread.map(({ name }) => name).join("、")}</p>
          <Button
            size="sm"
            disabled={pending}
            onClick={() =>
              apply(() => remindDeliveryAction(source), "お知らせを送る予定に入れました")
            }
          >
            もう一度知らせる
          </Button>
        </div>
      ) : null}
      {paper.length > 0 ? (
        <ul className="divide-y divide-border border-y border-border">
          {paper.map(({ employeeId, name, id }) => (
            <li key={employeeId} className="flex flex-wrap items-center gap-2 py-2 text-sm">
              <span className="mr-auto break-words font-bold">{name}</span>
              <a className={buttonClass({ size: "sm" })} href={pdfHref(employeeId)}>
                PDF を書き出す
              </a>
              <label className="sr-only" htmlFor={id + "-" + employeeId + "-handoff-date"}>
                {name} 渡した日
              </label>
              <Input
                id={id + "-" + employeeId + "-handoff-date"}
                type="date"
                className="w-36"
                aria-label={name + " 渡した日"}
                max={todayInTokyo(new Date())}
                value={handoffDates[employeeId] ?? todayInTokyo(new Date())}
                onChange={(event) =>
                  setHandoffDates((dates) => ({
                    ...dates,
                    [employeeId]: event.currentTarget.value,
                  }))
                }
              />
              <Button
                size="sm"
                disabled={pending || id === null}
                onClick={() => {
                  if (id)
                    apply(
                      () =>
                        recordHandoffAction({
                          id,
                          handedOn: handoffDates[employeeId] ?? todayInTokyo(new Date()),
                        }),
                      "渡した日を記録しました",
                    );
                }}
              >
                渡した日を記録
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      {handed.length ? (
        <ul className="divide-y divide-border border-y border-border">
          {handed.map(({ employeeId, name, id: deliveryId, handedAt }) => (
            <li key={employeeId} className="flex flex-wrap items-center gap-2 py-2 text-sm">
              <span className="mr-auto break-words font-bold">
                {name} · 渡した日 {handedAt ? handoffDateLabel.format(handedAt) : ""}
              </span>
              <Button
                size="sm"
                variant="ghost"
                disabled={pending || deliveryId === null}
                onClick={() => {
                  if (deliveryId)
                    apply(() => undoHandoffAction(deliveryId), "渡した日の記録を取り消しました");
                }}
              >
                記録を取り消す
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      {available.length > 0 || scheduled ? (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            setError(null);
            setOpen("revoke");
          }}
        >
          公開を取り下げる
        </Button>
      ) : null}
      <Sheet
        open={open !== null}
        onClose={() => {
          if (!pending) setOpen(null);
        }}
        title={open === "revoke" ? "公開を取り下げる" : publicationLabel}
        description={plan.title}
        footer={
          open === "revoke" ? (
            <Button
              variant="danger"
              disabled={pending}
              onClick={() => apply(() => revokeDeliveryAction(source), "公開を取り下げました")}
            >
              取り下げる
            </Button>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button
                variant="primary"
                disabled={pending || !Number.isFinite(selected.getTime()) || selected <= now}
                onClick={() =>
                  apply(() => publishDeliveryAction({ ...source, at }), "公開を予約しました")
                }
              >
                {Number.isFinite(selected.getTime())
                  ? `${dateLabel.format(selected)} に公開`
                  : "日時を指定して公開"}
              </Button>
              <Button
                disabled={pending}
                onClick={() =>
                  apply(() => publishDeliveryAction({ ...source, at: "now" }), "公開しました")
                }
              >
                今すぐ公開
              </Button>
            </div>
          )
        }
      >
        <div className="space-y-4">
          {error ? (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          ) : null}
          {open === "revoke" ? (
            <p>本人画面から資料を開けなくなります。</p>
          ) : (
            <>
              <FormField label="公開の日時（日本時間）" htmlFor={dateId}>
                <Input
                  id={dateId}
                  type="datetime-local"
                  value={at}
                  onChange={(event) => setAt(event.currentTarget.value)}
                />
              </FormField>
              <p className="text-sm">
                本人の画面 {eligible} 人 · PDF {unassigned.length - eligible} 人
              </p>
              <details className="text-sm text-muted">
                <summary className="cursor-pointer">文面を見る</summary>
                <p className="mt-2">
                  公開された給与資料が 1 件あります。本人の画面からご確認ください。
                </p>
              </details>
            </>
          )}
        </div>
      </Sheet>
    </section>
  );
}
