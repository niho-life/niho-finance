"use client";
import { useId, useState } from "react";
import { Button, ButtonLink } from "@/components/ui/button";
import { FormField, Select } from "@/components/ui/form";
import { Sheet } from "@/components/ui/sheet";
import type { LeaveData } from "./data";

export function ExportButton({ data }: { data: LeaveData }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const current = Number(data.today.slice(0, 4));
  const [year, setYear] = useState(current);
  const years = new Set([current]);
  for (const row of data.rows) {
    for (const use of row.history) years.add(Number(use.date.slice(0, 4)));
    for (const g of row.grants) {
      if (!g.days) continue;
      const end = Math.min(current, Number(g.expiresOn.slice(0, 4)));
      for (let y = Number(g.baseOn.slice(0, 4)); y <= end; y++) years.add(y);
    }
  }
  return (
    <>
      <Button
        className="min-h-11"
        onClick={() => {
          setYear(current);
          setOpen(true);
        }}
      >
        書き出す
      </Button>
      <Sheet title="年次有給休暇管理簿" open={open} onClose={() => setOpen(false)}>
        <div className="grid gap-3">
          <FormField label="年" htmlFor={id}>
            <Select
              id={id}
              className="min-h-11"
              value={year}
              onChange={(e) => setYear(Number(e.currentTarget.value))}
            >
              {[...years]
                .sort((a, b) => b - a)
                .map((y) => (
                  <option key={y} value={y}>
                    {y} 年
                  </option>
                ))}
            </Select>
          </FormField>
          {["csv", "pdf"].map((format) => (
            <ButtonLink
              key={format}
              className="min-h-11"
              href={`/leave/export?year=${year}&format=${format}`}
              download
              prefetch={false}
            >
              {format.toUpperCase()}を書き出す
            </ButtonLink>
          ))}
        </div>
      </Sheet>
    </>
  );
}
