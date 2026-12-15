"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";

/** Positions a native popover beside its label and lets the browser handle light dismissal. */
export function InfoButton({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const name = `${label}について`;

  useEffect(() => {
    if (!open || !trigger.current || !panel.current) return;
    const button = trigger.current;
    const popover = panel.current;
    const gap = 6;
    const padding = 16;

    function place() {
      const anchor = button.getBoundingClientRect();
      const width = popover.offsetWidth;
      const maxLeft = window.innerWidth - width - padding;
      popover.style.left = `${Math.max(padding, Math.min(anchor.left, maxLeft))}px`;
      const below = window.innerHeight - anchor.bottom - gap - padding;
      const above = anchor.top - gap - padding;
      const flip = popover.scrollHeight > below && above > below;
      popover.style.top = flip ? "auto" : `${Math.max(padding, anchor.bottom + gap)}px`;
      popover.style.bottom = flip ? `${window.innerHeight - anchor.top + gap}px` : "auto";
      popover.style.maxHeight = `${Math.max(0, flip ? above : below)}px`;
    }

    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open]);

  return (
    <>
      <button
        ref={trigger}
        type="button"
        popoverTarget={id}
        aria-label={name}
        aria-expanded={open}
        aria-controls={id}
        data-info-trigger=""
        className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center align-middle text-muted hover:text-text"
      >
        <span
          aria-hidden="true"
          className="inline-flex size-3.5 items-center justify-center rounded-full border border-current text-[10px] leading-none font-bold"
        >
          i
        </span>
      </button>
      <span
        ref={panel}
        id={id}
        popover="auto"
        role="dialog"
        aria-label={name}
        tabIndex={-1}
        onToggle={(event) => {
          const isOpen = event.newState === "open";
          setOpen(isOpen);
          if (isOpen) {
            event.currentTarget.focus({ preventScroll: true });
          } else {
            // Light dismissal also dispatches the outside pointer event. Restore focus after it.
            window.requestAnimationFrame(() => {
              if (!document.activeElement?.closest("[data-info-trigger],[popover]:popover-open")) {
                trigger.current?.focus({ preventScroll: true });
              }
            });
          }
        }}
        className="fixed inset-auto m-0 w-[min(280px,calc(100vw-32px))] overflow-auto rounded-lg border border-border bg-surface p-3 text-[13px] leading-relaxed font-normal text-text shadow-float"
      >
        {children}
      </span>
    </>
  );
}
