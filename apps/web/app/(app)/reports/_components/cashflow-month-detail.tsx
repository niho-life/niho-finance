"use client";

import { useState } from "react";
import { Sheet } from "@/components/ui/sheet";

export function CashflowMonthDetail({
  value,
  label,
  danger,
  events,
}: {
  value: string;
  label: string;
  danger?: boolean;
  events: { key: string; date: string; label: string; amount: string }[];
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        aria-label={`${label} ${value} の内訳を開く`}
        onClick={() => setOpen(true)}
        className={`num underline decoration-border-2 underline-offset-4 hover:decoration-current ${danger ? "text-danger" : ""}`}
      >
        {value}
      </button>
      {open ? (
        <Sheet open onClose={() => setOpen(false)} title={label}>
          {events.length ? (
            <ul className="divide-y divide-border text-sm">
              {events.map((event) => (
                <li key={event.key} className="flex justify-between gap-3 py-3">
                  <span>
                    <span className="mr-2 text-xs text-muted">{event.date}</span>
                    {event.label}
                  </span>
                  <span className="num shrink-0">{event.amount}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted">この期間の予定はありません。</p>
          )}
        </Sheet>
      ) : null}
    </>
  );
}
