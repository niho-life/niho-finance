"use client";

import { useId, useRef, type ReactNode } from "react";
import { Button } from "./button";
import { useModalDialog } from "./modal-dialog";

export interface ConfirmDialogProps {
  open: boolean;
  title: ReactNode;
  /** The impact of the operation: counts, amounts, periods (10 §2). */
  children?: ReactNode;
  /** A result verb: 登録 / 作成 / 保存 / 無効にする. */
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
  variant?: "default" | "danger";
  pending?: boolean;
  keepFocusWhilePending?: boolean;
  confirmDisabled?: boolean;
  buttonClassName?: string | undefined;
  /** An error from the last attempt, shown in the dialog. */
  error?: string | null;
}

/**
 * Confirmation with a native modal `<dialog>` (never `window.confirm`). It opens on its first
 * control: a field in `children` if there is one, else キャンセル, so that Enter never confirms by
 * accident. Esc closes it (not while pending) and the focus goes back to the button that opened it
 * (05-ui-ux §3.1).
 */
export function ConfirmDialog({
  open,
  title,
  children,
  confirmLabel,
  onConfirm,
  onCancel,
  variant = "default",
  pending = false,
  keepFocusWhilePending = false,
  confirmDisabled = false,
  buttonClassName,
  error,
}: ConfirmDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useModalDialog(ref, open);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        if (!pending) onCancel();
      }}
      onClose={(event) => {
        if (event.target !== event.currentTarget) return;
        if (open) onCancel();
      }}
      className="m-auto w-[min(440px,calc(100vw-32px))] rounded-card border border-border bg-surface p-0 text-text shadow-float"
    >
      {open ? (
        <div className="flex max-h-[85dvh] flex-col gap-4 p-5">
          <h2 id={titleId} className="text-[16px] font-extrabold">
            {title}
          </h2>
          {children ? (
            <div className="min-h-0 overflow-y-auto text-[14px] leading-relaxed [overflow-wrap:anywhere]">
              {children}
            </div>
          ) : null}
          {error ? (
            <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-[13px] text-danger">
              {error}
            </p>
          ) : null}
          <div className="flex shrink-0 flex-wrap justify-end gap-2">
            <Button
              className={buttonClassName}
              variant="ghost"
              onClick={onCancel}
              disabled={pending}
            >
              キャンセル
            </Button>
            <Button
              className={buttonClassName}
              variant={variant === "danger" ? "danger" : "primary"}
              onClick={() => {
                if (pending) return;
                onConfirm();
              }}
              aria-disabled={pending || confirmDisabled}
              disabled={(pending && !keepFocusWhilePending) || confirmDisabled}
            >
              {pending ? "処理中…" : confirmLabel}
            </Button>
          </div>
        </div>
      ) : null}
    </dialog>
  );
}
