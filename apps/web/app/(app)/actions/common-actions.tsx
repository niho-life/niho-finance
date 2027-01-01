"use client";
import { UndoBar } from "@/components/ui/undo-bar";
import { useState, useRef, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, ButtonLink } from "@/components/ui/button";
import { actionWorkHref } from "@/lib/action-center-view";
import type { ActionDetailsProps } from "./page";
import { ActionRow } from "./action-row";
export function CommonActions({
  rows,
  initialItem,
  today,
  thisYear,
  empty,
  query,
  nextPageItem,
  previousPageItem,
  completeCalendarItem,
  reopenCalendarItem,
}: ActionDetailsProps) {
  const router = useRouter();
  const [selected, setSelected] = useState(initialItem);
  const [pending, startTransition] = useTransition();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const rowRefs = useRef(new Map<string, HTMLLIElement>());
  const [undo, setUndo] = useState<{
    key: number;
    message: string;
    id: string;
    item: string;
  } | null>(null);
  const sequence = useRef(0);
  function reopen() {
    if (!undo || !reopenCalendarItem || pending) return;
    setUndo(null);
    startTransition(async () => {
      const result = await reopenCalendarItem(undo.id);
      if (result.ok) router.refresh();
      else setErrors((previous) => ({ ...previous, [undo.item]: result.error }));
    });
  }
  return (
    <>
      {rows.length ? (
        <ul
          aria-label="要対応の一覧"
          className="divide-y divide-border rounded-card [&>li:first-child]:rounded-t-card [&>li:last-child]:rounded-b-card border border-border bg-surface"
        >
          {rows.map((item, index) => {
            const next = rows[index + 1]?.key ?? rows[index - 1]?.key;
            const workHref = item.href
              ? actionWorkHref(item.href, {
                  ...query,
                  item: item.key,
                  next:
                    rows[index + 1]?.key ||
                    nextPageItem ||
                    rows[index - 1]?.key ||
                    previousPageItem,
                })
              : undefined;
            function rememberReturn() {
              const url = new URL(window.location.href);
              url.searchParams.set("item", item.key);
              if (next) url.searchParams.set("next", next);
              else url.searchParams.delete("next");
              window.history.replaceState(null, "", url);
            }
            return (
              <ActionRow
                key={item.key}
                item={item}
                current={selected || rows[0]?.key}
                rowRefs={rowRefs}
                setSelected={setSelected}
                today={today}
                thisYear={thisYear}
                workHref={workHref}
                rememberReturn={rememberReturn}
                issue={errors[item.key]}
                onKeyDown={(event) => {
                  if (
                    event.target !== event.currentTarget ||
                    event.metaKey ||
                    event.ctrlKey ||
                    event.altKey ||
                    event.shiftKey ||
                    event.nativeEvent.isComposing
                  )
                    return;
                  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                    event.preventDefault();
                    const target = rows[index + (event.key === "ArrowDown" ? 1 : -1)];
                    if (target) rowRefs.current.get(target.key)?.focus();
                  } else if (workHref && ["enter", "e"].includes(event.key.toLowerCase())) {
                    event.preventDefault();
                    rememberReturn();
                    router.push(workHref);
                  }
                }}
              >
                <div />
                <div className="flex min-w-0 flex-wrap items-center justify-end gap-1">
                  {item.calendarId && completeCalendarItem ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={pending}
                      onClick={() => {
                        startTransition(async () => {
                          const result = await completeCalendarItem(item.calendarId!);
                          if (result.ok) {
                            setUndo({
                              key: ++sequence.current,
                              message: `「${item.title}」を完了にしました`,
                              id: item.calendarId!,
                              item: item.key,
                            });
                            router.refresh();
                          } else
                            setErrors((previous) => ({ ...previous, [item.key]: result.error }));
                        });
                      }}
                    >
                      {item.label}
                    </Button>
                  ) : workHref ? (
                    <ButtonLink
                      href={workHref}
                      onNavigate={rememberReturn}
                      size="sm"
                      variant="secondary"
                      className="max-w-full whitespace-normal"
                    >
                      {item.label}
                    </ButtonLink>
                  ) : (
                    <span className="text-sm text-muted">{item.label}</span>
                  )}
                </div>
              </ActionRow>
            );
          })}
        </ul>
      ) : (
        empty
      )}
      <UndoBar undo={undo} onUndo={reopen} onExpire={() => setUndo(null)} />
    </>
  );
}
