"use client";

import { useEffect, useEffectEvent, type ReactNode } from "react";

const DURATION_MS = 5_000;

/**
 * 5 秒の取消 (15 §7): 「No. 12 を登録しました」 with 取消 at the bottom centre, where the toast shows
 * (the same look; it has a button, so the statements screen owns it). Z does the same while it shows.
 */
export function UndoBar<T extends { key: number; message: string }>({
  children,
  undo,
  onUndo,
  onExpire,
}: {
  children?: ReactNode;
  undo: T | null;
  onUndo: (undo: T) => void;
  onExpire: () => void;
}) {
  const expire = useEffectEvent(onExpire);
  const key = undo?.key ?? null;

  const undoByKey = useEffectEvent((event: globalThis.KeyboardEvent) => {
    if (
      !undo ||
      event.defaultPrevented ||
      event.key.toLowerCase() !== "z" ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.isComposing ||
      document.querySelector("dialog[open]")
    )
      return;
    const target = event.target;
    if (
      target instanceof HTMLElement &&
      (target.isContentEditable || target.closest("input, textarea, select"))
    )
      return;
    event.preventDefault();
    onUndo(undo);
  });
  useEffect(() => {
    if (key === null) return;
    const listener = (event: globalThis.KeyboardEvent) => undoByKey(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, [key]);

  useEffect(() => {
    if (key === null) return;
    const timer = setTimeout(() => expire(), DURATION_MS);
    return () => clearTimeout(timer);
  }, [key]);

  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 bottom-[calc(76px+env(safe-area-inset-bottom)+var(--selection-height,0px))] z-50 flex justify-center px-4 md:bottom-[calc(1.75rem+var(--selection-height,0px))]"
    >
      {undo ? (
        <div
          key={undo.key}
          role="status"
          className="pointer-events-auto flex max-w-[min(520px,100%)] flex-wrap items-center gap-x-3 gap-y-0.5 rounded-xl bg-text px-4 py-2.5 text-[13px] text-white shadow-float"
        >
          <span>{undo.message}</span>
          {children}
          <button
            type="button"
            onClick={() => onUndo(undo)}
            className="inline-flex min-h-7 shrink-0 items-center rounded-lg px-2 font-bold text-accent hover:bg-white/10"
          >
            取り消す
            <span className="ml-1 hidden text-[11px] font-normal text-white/60 md:inline">Z</span>
          </button>
        </div>
      ) : null}
    </div>
  );
}
