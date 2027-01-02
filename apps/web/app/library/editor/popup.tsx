"use client";

import { useEffect, useRef, type ReactNode } from "react";

/** A small panel at a place on the screen. Esc and a click outside close it (native popover). */
export function Popup({
  label,
  at,
  onClose,
  children,
}: {
  label: string;
  at: { left: number; top: number };
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    element.showPopover();
    const box = element.getBoundingClientRect();
    element.style.left = `${Math.max(8, Math.min(at.left, window.innerWidth - box.width - 8))}px`;
    element.style.top = `${Math.max(8, Math.min(at.top, window.innerHeight - box.height - 8))}px`;
    element.querySelector<HTMLElement>("[data-focus]")?.focus();
  }, [at.left, at.top]);
  return (
    <div
      ref={ref}
      popover="auto"
      role="dialog"
      aria-label={label}
      onToggle={(event) => {
        if (event.newState === "closed") onClose();
      }}
      style={{ left: at.left, top: at.top }}
      className="fixed inset-auto m-0 max-h-[70dvh] w-60 overflow-y-auto rounded-card border border-border bg-surface p-3 text-sm text-text shadow-float"
    >
      {children}
    </div>
  );
}

export function PopupItem({
  onClick,
  disabled,
  children,
}: {
  onClick: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="flex min-h-9 w-full items-center rounded-lg px-2 text-left enabled:hover:bg-surface-2 disabled:text-muted-2 max-md:min-h-11"
    >
      {children}
    </button>
  );
}
