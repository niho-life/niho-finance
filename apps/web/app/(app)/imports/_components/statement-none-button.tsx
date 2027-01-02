"use client";

import { formatMonthDay, type CalendarDate } from "@niho-finance/ledger";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { markStatementNoneAction } from "../statement-actions";

export function StatementNoneButton({
  walletId,
  walletName,
  through,
}: {
  walletId: string;
  walletName: string;
  /** The last day of the period on the screen: what the owner has checked. */
  through: CalendarDate;
}) {
  const router = useRouter();
  const toast = useToast();
  const [pending, startTransition] = useTransition();

  function mark() {
    startTransition(async () => {
      const result = await markStatementNoneAction(walletId, through);
      if (!result.ok) {
        toast(result.error, { tone: "error" });
      } else {
        toast(`${formatMonthDay(result.data)} まで取引なしにしました`);
      }
      router.refresh();
    });
  }

  return (
    <Button
      size="sm"
      className="max-md:px-2"
      onClick={mark}
      disabled={pending}
      aria-label={`${walletName} を取引なしにする`}
    >
      {pending ? "記録中…" : "取引なし"}
    </Button>
  );
}
