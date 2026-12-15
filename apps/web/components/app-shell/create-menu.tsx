"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { RECORD_GROUPS } from "./record-items";

const { expense, income, transfer } = RECORD_GROUPS;
const invoice = {
  label: "請求書・見積書",
  href: "/invoices/new",
  description: "取引先に渡す書類を作成",
};
const evidence = {
  label: "証憑を預ける",
  href: "/actions?upload=1",
  description: "領収書などを取り込む",
};
const DESKTOP_ITEMS = [expense, income, invoice, evidence, transfer];
const PHONE_ITEMS = [evidence, expense, income, invoice, transfer];

function CreateLinks({ phone, close }: { phone?: boolean; close: () => void }) {
  return (
    <ul className="p-2">
      {(phone ? PHONE_ITEMS : DESKTOP_ITEMS).map((item) => (
        <li key={item.href}>
          <Link
            href={item.href}
            onClick={close}
            className="flex min-h-12 flex-col justify-center rounded-lg px-3 py-2 hover:bg-track hover:text-primary focus-visible:outline-2 focus-visible:outline-primary"
          >
            <span className="text-sm font-bold">{item.label}</span>
            <span className="text-xs text-muted">{item.description}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** Desktop disclosure below the trigger and a modal sheet on phones. */
export function CreateMenu({ variant }: { variant: "sidebar" | "tab" }) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);

  if (variant === "sidebar") {
    return (
      <div
        className="relative mb-2"
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape" && open) {
            setOpen(false);
            buttonRef.current?.focus();
          }
        }}
      >
        <button
          ref={buttonRef}
          type="button"
          aria-expanded={open}
          aria-controls="create-desktop-menu"
          onClick={() => setOpen((value) => !value)}
          className="flex min-h-12 w-full flex-col items-center justify-center gap-0.5 rounded-[10px] bg-primary px-2 text-white hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary lg:flex-row lg:gap-2.5 lg:px-3"
        >
          <span aria-hidden="true" className="text-xl leading-none">
            ＋
          </span>
          <span className="text-[10px] lg:text-sm">記録する</span>
        </button>
        <nav
          id="create-desktop-menu"
          aria-label="記録する"
          hidden={!open}
          className="absolute top-full left-0 z-40 mt-2 w-60 rounded-xl border border-border bg-surface text-text shadow-float"
        >
          <CreateLinks close={() => setOpen(false)} />
        </nav>
      </div>
    );
  }

  function closeSheet() {
    dialogRef.current?.close();
  }

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          dialogRef.current?.showModal();
          setOpen(true);
        }}
        className="flex min-h-12 w-full flex-col items-center justify-center gap-0.5 text-[10px] font-bold text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
      >
        <span aria-hidden="true" className="text-2xl leading-none">
          ＋
        </span>
        <span>記録する</span>
      </button>
      <dialog
        ref={dialogRef}
        aria-labelledby="create-menu-title"
        onClose={() => {
          setOpen(false);
          buttonRef.current?.focus();
        }}
        onClick={(event) => {
          if (event.target === event.currentTarget) closeSheet();
        }}
        className="inset-x-0 top-auto bottom-0 mx-auto mb-0 max-h-[85dvh] w-full max-w-none overflow-auto rounded-t-xl border border-border bg-surface p-0 pb-[env(safe-area-inset-bottom)] text-text shadow-float backdrop:bg-black/40"
      >
        <div className="flex items-center justify-between border-b border-border px-5 py-3">
          <h2 id="create-menu-title" className="text-base font-bold">
            記録する
          </h2>
          <button
            type="button"
            onClick={closeSheet}
            className="min-h-10 rounded-lg px-3 text-sm font-medium text-muted hover:bg-track hover:text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          >
            閉じる
          </button>
        </div>
        <CreateLinks phone close={closeSheet} />
      </dialog>
    </>
  );
}
