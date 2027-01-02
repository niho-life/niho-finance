"use client";

import { useRouter } from "next/navigation";
import { Select } from "@/components/ui/form";

export function ReportSelect({
  groups,
  current,
  label = "報告の種類",
  className = "min-h-11 w-full",
}: {
  groups: { label: string; entries: { href: string; label: string }[] }[];
  current: string;
  label?: string;
  className?: string;
}) {
  const router = useRouter();
  return (
    <Select
      aria-label={label}
      value={current}
      onChange={(event) => router.push(event.currentTarget.value)}
      className={className}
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
