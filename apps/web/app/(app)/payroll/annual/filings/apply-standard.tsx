"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { yearMonthLabel, type YearMonth } from "@niho-finance/payroll";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { saveStandardRemunerationAction } from "../../actions";

export function ApplyStandard({
  employeeId,
  month,
  health,
  pension,
  applied,
}: {
  employeeId: string;
  month: YearMonth;
  health: string | null;
  pension: string | null;
  applied: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <div className="flex flex-wrap items-center gap-2">
      {applied ? (
        <span className="text-sm text-muted">反映済み</span>
      ) : (
        <Button
          size="sm"
          disabled={pending}
          onClick={() =>
            start(async () => {
              const result = await saveStandardRemunerationAction({
                employeeId,
                effectiveMonth: month,
                health,
                pension,
              });
              if (!result.ok) {
                setError(result.error);
                return;
              }
              setError(null);
              toast("標準報酬月額を反映しました");
              router.refresh();
            })
          }
        >
          {yearMonthLabel(month)}分から反映
        </Button>
      )}
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
