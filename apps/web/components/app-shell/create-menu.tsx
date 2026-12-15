"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, type ChangeEvent } from "react";
import { NavIcon } from "./icons";
import { useToast } from "@/components/ui/toast";
import { uploadDocument } from "@/lib/documents/upload-client";

export type CreateItem =
  { kind: "link"; label: string; href: string } | { kind: "camera"; label: string };

const EXPENSE: CreateItem = { kind: "link", label: "経費", href: "/record?type=expense" };
const INCOME: CreateItem = { kind: "link", label: "売上・収入", href: "/record?type=income" };
const INVOICE: CreateItem = { kind: "link", label: "請求書・見積書", href: "/invoices/new" };
const EVIDENCE: CreateItem = {
  kind: "link",
  label: "証憑を預ける",
  href: "/actions?upload=1",
};
const TRANSFER: CreateItem = { kind: "link", label: "振替・伝票", href: "/record?type=transfer" };
const CAMERA: CreateItem = { kind: "camera", label: "証憑を撮影" };
export const PHONE_CAMERA_INPUT = { accept: "image/*", capture: "environment" } as const;
export const DESKTOP_CREATE_ITEMS: readonly CreateItem[] = [
  EXPENSE,
  INCOME,
  INVOICE,
  EVIDENCE,
  TRANSFER,
];
export const PHONE_CREATE_ITEMS: readonly CreateItem[] = [
  CAMERA,
  EXPENSE,
  INCOME,
  INVOICE,
  TRANSFER,
];

/** The shared PC CTA and phone ＋ tab. Native dialog behavior supports Tab and Escape. */
export function CreateMenu({ variant }: { variant: "sidebar" | "tab" }) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const router = useRouter();
  const toast = useToast();
  const items = variant === "tab" ? PHONE_CREATE_ITEMS : DESKTOP_CREATE_ITEMS;

  function showMenu() {
    if (dialogRef.current && !dialogRef.current.open) {
      dialogRef.current.showModal();
      setOpen(true);
    }
  }

  function closeMenu() {
    if (dialogRef.current?.open) dialogRef.current.close();
  }

  async function capture(event: ChangeEvent<HTMLInputElement>) {
    const [file] = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = "";
    if (!file || capturing) return;
    closeMenu();
    setCapturing(true);
    const result = await uploadDocument(file, { source: "camera" });
    setCapturing(false);
    if (result.outcome === "error") {
      toast(result.message, { tone: "error" });
      return;
    }
    toast(result.outcome === "saved" ? "証憑を保存しました" : "保存済みの証憑を使います");
    router.push(`/record?type=expense&document=${encodeURIComponent(result.documentId)}`);
  }

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={showMenu}
        className={
          variant === "sidebar"
            ? "mb-2 flex min-h-12 w-full flex-col items-center justify-center gap-0.5 rounded-[10px] bg-primary px-2 text-white hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary lg:flex-row lg:gap-2.5 lg:px-3"
            : "flex min-h-12 w-full flex-col items-center justify-center gap-0.5 text-[10px] font-bold text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
        }
      >
        <span
          aria-hidden="true"
          className={variant === "sidebar" ? "text-xl leading-none" : "text-2xl leading-none"}
        >
          ＋
        </span>
        <span className={variant === "sidebar" ? "text-[10px] lg:text-sm" : undefined}>
          記録する
        </span>
      </button>
      <dialog
        ref={dialogRef}
        aria-labelledby={`create-menu-title-${variant}`}
        onClose={() => {
          setOpen(false);
          buttonRef.current?.focus();
        }}
        onClick={(event) => {
          if (event.target === event.currentTarget) closeMenu();
        }}
        className="m-auto w-[min(420px,calc(100%-24px))] rounded-xl border border-border bg-surface p-0 text-text shadow-float backdrop:bg-black/40"
      >
        <div className="flex items-center justify-between border-b border-border px-5 py-4">
          <h2 id={`create-menu-title-${variant}`} className="text-base font-bold">
            記録する
          </h2>
          <button
            type="button"
            onClick={closeMenu}
            className="min-h-10 rounded-lg px-3 text-sm font-medium text-muted hover:bg-black/[0.04] hover:text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          >
            閉じる
          </button>
        </div>
        <ul className="px-5 py-2">
          {items.map((item) => (
            <li key={item.kind === "link" ? item.href : item.kind}>
              {item.kind === "camera" ? (
                <label className="flex min-h-12 cursor-pointer items-center gap-2 border-b border-border py-2 font-bold hover:text-primary focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-primary">
                  <NavIcon name="camera" className="size-5" />
                  {capturing ? "保存中…" : item.label}
                  <input
                    type="file"
                    accept={PHONE_CAMERA_INPUT.accept}
                    capture={PHONE_CAMERA_INPUT.capture}
                    className="sr-only"
                    disabled={capturing}
                    onChange={(event) => void capture(event)}
                  />
                </label>
              ) : (
                <Link
                  href={item.href}
                  onClick={closeMenu}
                  className="flex min-h-12 items-center border-b border-border py-2 font-bold last:border-b-0 hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                >
                  {item.label}
                </Link>
              )}
            </li>
          ))}
        </ul>
      </dialog>
    </>
  );
}
