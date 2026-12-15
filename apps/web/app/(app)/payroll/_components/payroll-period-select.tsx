"use client";

import { useRouter } from "next/navigation";
import { Select } from "@/components/ui/form";

export function PayrollPeriodSelect({
  selected,
  options,
}: {
  selected: string;
  options: { href: string; label: string }[];
}) {
  const router = useRouter();

  return (
    <Select
      aria-label="支給"
      className="w-full sm:w-auto"
      value={selected}
      onChange={(event) => router.push(event.currentTarget.value)}
    >
      {options.map(({ href, label }) => (
        <option key={href} value={href}>
          {label}
        </option>
      ))}
    </Select>
  );
}

export function PayrollStage({ current }: { current: "計算中" | "確定" | "公開" }) {
  const stages = ["計算中", "確定", "公開"];
  return (
    <ol className="flex items-center gap-2 text-sm text-muted" aria-label="支給の段階">
      {stages.map((stage, index) => (
        <li key={stage} className="flex items-center gap-2">
          {index > 0 ? <span aria-hidden="true">›</span> : null}
          <span
            aria-current={stage === current ? "step" : undefined}
            className="aria-[current=step]:font-bold aria-[current=step]:text-text"
          >
            {stage}
          </span>
        </li>
      ))}
    </ol>
  );
}
