"use client";
import { useState } from "react";
import { Button, ButtonLink } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";

export function ExportButton({ month }: { month: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button className="min-h-11" onClick={() => setOpen(true)}>
        書き出す
      </Button>
      <Sheet title="勤怠の書き出し" open={open} onClose={() => setOpen(false)}>
        <div className="grid gap-3">
          {["日ごと", "集計"].map((label, i) => (
            <ButtonLink
              key={label}
              className="min-h-11"
              href={`/attendance/export?month=${month}&kind=${i ? "summary" : "days"}`}
              download
              prefetch={false}
            >
              {label}のCSVを書き出す
            </ButtonLink>
          ))}
        </div>
      </Sheet>
    </>
  );
}
