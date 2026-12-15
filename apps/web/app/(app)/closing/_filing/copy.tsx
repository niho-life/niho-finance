"use client";

import { useToast } from "@/components/ui/toast";

export function CopyFilingValue({
  value,
  label,
  display,
}: {
  value: string;
  label: string;
  display: string;
}) {
  const toast = useToast();
  return (
    <button
      type="button"
      aria-label={`${label}をコピー`}
      className="num max-w-full break-all rounded px-1 text-right font-semibold text-primary underline-offset-2 hover:underline focus-visible:outline"
      onClick={() => {
        if (!navigator.clipboard) {
          toast("値を選択してコピーしてください");
          return;
        }
        void navigator.clipboard
          .writeText(value)
          .then(() => toast("値をコピーしました"))
          .catch(() => toast("値を選択してコピーしてください"));
      }}
    >
      {display}
    </button>
  );
}
