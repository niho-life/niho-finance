"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button, ButtonLink } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { formatDateTime } from "@/lib/format";
import { cancelSaleMailScheduleAction } from "./actions";

export interface ScheduleSummary {
  id: string;
  scheduledAt: Date;
  heldAt?: Date | null;
  status: "pending" | "processing" | "failed";
}

export function ScheduleControls({
  id,
  receipt,
  href,
  schedule,
}: {
  id: string;
  receipt?: boolean;
  href: string;
  schedule: ScheduleSummary | null;
}) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  const router = useRouter();
  if (!schedule)
    return (
      <ButtonLink href={href} size="sm">
        日時を決めて送る
      </ButtonLink>
    );
  return (
    <section
      aria-label="送付予約"
      className="my-3 flex flex-wrap items-center gap-2 rounded-card border border-border p-3 text-sm"
    >
      <span className="font-bold">
        {schedule.status === "processing"
          ? "送付処理中"
          : schedule.status === "failed"
            ? "予約した送付に失敗"
            : schedule.heldAt
              ? "送付予約（確認待ち）"
              : "送付予約"}
      </span>
      <time dateTime={schedule.scheduledAt.toISOString()}>
        {formatDateTime(schedule.scheduledAt)}
      </time>
      {schedule.status !== "processing" ? (
        <>
          <ButtonLink href={href} size="sm">
            {schedule.status === "failed" ? "送付を確認する" : "予約を変更"}
          </ButtonLink>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setOpen(true);
              setError(null);
            }}
          >
            {schedule.status === "failed" ? "確認済みにする" : "予約を取り消す"}
          </Button>
          <ConfirmDialog
            open={open}
            title={
              schedule.status === "failed" ? "送付の失敗を確認済みにする" : "送付予約を取り消す"
            }
            confirmLabel={schedule.status === "failed" ? "確認済みにする" : "取り消す"}
            pending={pending}
            error={error}
            onCancel={() => setOpen(false)}
            onConfirm={() =>
              startTransition(async () => {
                const result = await cancelSaleMailScheduleAction({
                  id,
                  receipt,
                  scheduleId: schedule.id,
                });
                if (!result.ok) {
                  setError(result.error);
                  return;
                }
                setOpen(false);
                toast(
                  schedule.status === "failed"
                    ? "送付の失敗を確認しました"
                    : "送付予約を取り消しました",
                );
                router.refresh();
              })
            }
          >
            <p>{formatDateTime(schedule.scheduledAt)}</p>
          </ConfirmDialog>
        </>
      ) : null}
    </section>
  );
}
