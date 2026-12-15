"use client";

import { useRouter } from "next/navigation";
import { Select } from "@/components/ui/form";

export function ReportSelect({
  groups,
  current,
}: {
  groups: { label: string; entries: { href: string; label: string }[] }[];
  current: string;
}) {
  const router = useRouter();
  return (
    <Select
      aria-label="報告の種類"
      value={current}
      onChange={(event) => router.push(event.currentTarget.value)}
      className="min-h-9 w-full"
    >
      {groups.map((group) => (
        <optgroup key={group.label} label={group.label}>
          {group.entries.map((entry) => (
            <option key={entry.href} value={entry.href}>
              {entry.label}
            </option>
          ))}
        </optgroup>
      ))}
    </Select>
  );
}
