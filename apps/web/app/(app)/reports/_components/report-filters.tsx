"use client";

import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";

export function ReportFilters({
  values,
  children,
}: {
  values: Readonly<Record<string, string | null>>;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" variant="secondary" size="sm" onClick={() => setOpen(true)}>
        絞り込み
      </Button>
      {!open
        ? Object.entries(values).map(([name, value]) => (
            <input key={name} type="hidden" name={name} value={value ?? ""} />
          ))
        : null}
      <Sheet
        open={open}
        onClose={() => setOpen(false)}
        title="絞り込み"
        footer={<Button type="submit">絞り込む</Button>}
      >
        <div className="grid gap-4">{children}</div>
      </Sheet>
    </>
  );
}
