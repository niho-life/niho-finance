"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { Button, ButtonLink } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { setHandoverSkippedAction } from "./actions";
import type { HandoverRow } from "./rows";

/** 引き継ぎの順番と、それぞれの状態・次の操作 (10 §3.2). */
export function HandoverList({ rows }: { rows: HandoverRow[] }) {
  const router = useRouter();
  const toast = useToast();
  const [pending, startTransition] = useTransition();

  function setSkipped(row: HandoverRow, skipped: boolean) {
    startTransition(async () => {
      const result = await setHandoverSkippedAction(row.key, skipped);
      if (!result.ok) {
        toast(result.error, { tone: "error" });
        return;
      }
      toast(skipped ? `「${row.title}」を不要にしました` : `「${row.title}」を戻しました`);
      router.refresh();
    });
  }

  return (
    <ol className="max-w-3xl border-t border-border">
      {rows.map((row, index) => {
        const settled = row.status !== "open" && row.status !== "waiting";
        return (
          <li
            key={row.key}
            className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border py-3.5"
          >
            <span
              aria-hidden="true"
              className={`num w-5 shrink-0 text-center text-[14px] font-bold ${settled ? "text-primary-ink" : "text-muted"}`}
            >
              {row.status === "done" ? "✓" : index + 1}
            </span>
            <div className="min-w-0 flex-1 basis-40">
              <p className={`text-[14px] font-bold break-words ${settled ? "text-muted" : ""}`}>
                {row.title}
              </p>
              <p className="num text-[13px] text-muted">{row.state}</p>
            </div>
            <div className="ml-auto flex shrink-0 items-center gap-1.5">
              {settled ? null : (
                <Button
                  size="sm"
                  variant="ghost"
                  className="min-h-11"
                  disabled={pending}
                  aria-label={`${row.title} を不要にする`}
                  onClick={() => setSkipped(row, true)}
                >
                  不要にする
                </Button>
              )}
              {row.status === "skipped" ? (
                <Button
                  size="sm"
                  variant="ghost"
                  className="min-h-11"
                  disabled={pending}
                  aria-label={`${row.title} を戻す`}
                  onClick={() => setSkipped(row, false)}
                >
                  戻す
                </Button>
              ) : null}
              {row.link ? (
                <ButtonLink
                  size="sm"
                  className="min-h-11"
                  variant={row.link.primary ? "primary" : "secondary"}
                  href={row.link.href}
                  aria-label={`${row.title} を${row.link.label}`}
                >
                  {row.link.label}
                </ButtonLink>
              ) : null}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
