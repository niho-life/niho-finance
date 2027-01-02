"use client";

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useModalDialog } from "./modal-dialog";

export function MoreMenu({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ left: 0, top: 0 });
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  useModalDialog(dialog, open);

  useEffect(() => {
    if (!open) return;
    const element = dialog.current;
    if (!element) return;
    const closeOutside = (event: MouseEvent) => {
      if (event.target === element) setOpen(false);
    };
    // A dialog opened from the menu is drawn inside it: the menu closes with that dialog.
    const closeWithChild = (event: Event) => {
      if (event.target !== element) setOpen(false);
    };
    element.addEventListener("click", closeOutside);
    element.addEventListener("close", closeWithChild, true);
    return () => {
      element.removeEventListener("click", closeOutside);
      element.removeEventListener("close", closeWithChild, true);
    };
  }, [open]);

  return (
    <>
      <button
        ref={opener}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          const bounds = opener.current?.getBoundingClientRect();
          if (bounds)
            setPosition({
              left: Math.max(8, Math.min(bounds.right - 288, window.innerWidth - 296)),
              top: Math.min(bounds.bottom + 4, Math.max(8, window.innerHeight - 360)),
            });
          setOpen(true);
        }}
        className="cursor-pointer max-md:min-h-11 rounded-lg border border-border px-3 py-1.5 text-sm font-bold"
      >
        その他
      </button>
      <dialog
        ref={dialog}
        aria-label="その他"
        onCancel={(event) => {
          event.preventDefault();
          setOpen(false);
        }}
        onClose={() => {
          setOpen(false);
          opener.current?.focus();
        }}
        onClick={(event) => {
          if (event.target !== event.currentTarget && (event.target as HTMLElement).closest("a"))
            setOpen(false);
        }}
        style={
          {
            "--menu-left": `${position.left}px`,
            "--menu-top": `${position.top}px`,
          } as CSSProperties
        }
        className="fixed inset-x-0 bottom-0 top-auto m-0 max-h-[85dvh] w-full max-w-full overflow-y-auto rounded-t-card border border-border bg-surface p-4 text-text shadow-float backdrop:bg-black/30 md:bottom-auto md:left-[var(--menu-left)] md:top-[var(--menu-top)] md:w-72 md:rounded-card md:backdrop:bg-transparent"
      >
        <div className="mb-3 flex items-center justify-between">
          <span className="font-bold">その他</span>
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="max-md:min-h-11 text-sm underline"
          >
            閉じる
          </button>
        </div>
        <div className="grid gap-2">{children}</div>
      </dialog>
    </>
  );
}
