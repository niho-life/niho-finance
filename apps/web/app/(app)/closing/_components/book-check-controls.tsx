"use client";

import {
  BOOK_CHECK_LABELS,
  EXPENSE_ASSET_REASONS,
  type BookCheckKind,
  type CalendarDate,
} from "@niho-finance/ledger";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { saveMonthlyBookCheckAction } from "../book-check-actions";

interface PeriodProps {
  kind: BookCheckKind;
  from: CalendarDate;
  to: CalendarDate;
}

export function BookCheckVisibilityButton({
  kind,
  from,
  to,
  hidden,
}: PeriodProps & { hidden: boolean }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState("");
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        disabled={pending}
        onClick={() =>
          start(async () => {
            setError("");
            const result = await saveMonthlyBookCheckAction({
              kind,
              from,
              to,
              target: "*",
              reason: null,
              confirmed: !hidden,
            });
            if (!result.ok) setError(result.error);
          })
        }
      >
        {hidden ? "点検に戻す" : "この点検を出さない"}
      </Button>
      {error ? (
        <p role="alert" className="text-[13px] text-danger">
          {error}
        </p>
      ) : null}
    </>
  );
}

const OTHER = "その他の理由";

export function ConfirmBookCheck({
  kind,
  from,
  to,
  target,
  title,
}: PeriodProps & {
  target: string;
  title: string;
}) {
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [reason, setReason] = useState("");
  const [other, setOther] = useState("");
  const [error, setError] = useState("");
  const resolved = reason === OTHER ? other.trim() : reason;
  const choices =
    kind === "supplies"
      ? [EXPENSE_ASSET_REASONS.bulk, EXPENSE_ASSET_REASONS.repair]
      : kind === "cash" || kind === "advances"
        ? ["この残高で正しい"]
        : kind === "partner"
          ? ["個別の取引先がない取引"]
          : ["この税区分で正しい"];

  function save() {
    start(async () => {
      const result = await saveMonthlyBookCheckAction({
        kind,
        from,
        to,
        target,
        reason: resolved,
        confirmed: true,
      });
      if (!result.ok) setError(result.error);
      else setOpen(false);
    });
  }

  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        onClick={() => {
          setReason("");
          setOther("");
          setError("");
          setOpen(true);
        }}
      >
        問題なしにする
      </Button>
      {open ? (
        <Sheet
          open
          title="問題なしにする"
          description={`${BOOK_CHECK_LABELS[kind]} · ${title}`}
          onClose={() => {
            if (!pending) setOpen(false);
          }}
          footer={
            <Button variant="primary" disabled={!resolved || pending} onClick={save}>
              問題なしにする
            </Button>
          }
        >
          <label className="flex flex-col gap-1 text-[13px] font-bold">
            理由
            <select
              className="control"
              value={reason}
              onChange={(event) => setReason(event.currentTarget.value)}
            >
              <option value="">選んでください</option>
              {[...choices, OTHER].map((choice) => (
                <option key={choice}>{choice}</option>
              ))}
            </select>
          </label>
          {reason === OTHER ? (
            <textarea
              className="control mt-3 w-full"
              aria-label="理由を書く"
              value={other}
              maxLength={200}
              onChange={(event) => setOther(event.currentTarget.value)}
            />
          ) : null}
          {error ? (
            <p role="alert" className="mt-2 text-sm text-danger">
              {error}
            </p>
          ) : null}
        </Sheet>
      ) : null}
    </>
  );
}
