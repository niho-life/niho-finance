"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, type ChangeEvent } from "react";
import { buttonClass } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { uploadDocument } from "@/lib/documents/upload-client";
import {
  addDeposited,
  DepositedEvidence,
  depositedFile,
  type DepositedFile,
} from "./deposited-evidence";
import { NavIcon } from "./icons";
import { RECORD_GROUPS } from "./record-items";

const { expense, income, transfer } = RECORD_GROUPS;
const evidence = {
  label: "証憑を預ける",
  href: "/actions?upload=1",
  description: "領収書などを取り込む",
};
type LinkItem = { kind: "link"; href: string; label: string; description: string };
type CreateItem = LinkItem | { kind: "camera" | "photos"; label: string };

export const DESKTOP_CREATE_ITEMS: readonly LinkItem[] = [expense, income, evidence, transfer].map(
  (item) => ({ ...item, kind: "link" }),
);
export const PHONE_CREATE_ITEMS: readonly CreateItem[] = [
  { kind: "camera", label: "証憑を撮影" },
  { kind: "photos", label: "写真を選ぶ" },
  ...DESKTOP_CREATE_ITEMS.filter((item) => item.href !== evidence.href),
];
export function createItems(variant: "sidebar" | "tab", books: boolean) {
  if (variant === "sidebar")
    return books
      ? DESKTOP_CREATE_ITEMS
      : DESKTOP_CREATE_ITEMS.filter((item) => item.href === evidence.href);
  return books ? PHONE_CREATE_ITEMS : PHONE_CREATE_ITEMS.filter((item) => item.kind !== "link");
}
export const PHONE_CAMERA_INPUT = { accept: "image/*", capture: "environment" } as const;
/** Photos already taken: several at once, without opening the camera. */
export const PHONE_PHOTOS_INPUT = { accept: "image/*", multiple: true } as const;

const itemClass =
  "flex min-h-12 flex-col justify-center rounded-lg px-3 py-2 hover:bg-track hover:text-primary focus-visible:outline-2 focus-visible:outline-primary";
const phonePickClass =
  "min-h-11 w-full cursor-pointer focus-within:outline-2 focus-within:outline-primary";
export const phoneCameraPrimaryClass = buttonClass({
  variant: "primary",
  className: phonePickClass,
});
const phoneSecondaryClass = buttonClass({ variant: "secondary", className: phonePickClass });

export function CreateLinks({
  items,
  close,
  camera,
}: {
  items: readonly CreateItem[];
  close: () => void;
  camera?: {
    capturing: boolean;
    continuing: boolean;
    onCapture: (event: ChangeEvent<HTMLInputElement>) => void;
    onSelect?: (event: ChangeEvent<HTMLInputElement>) => void;
  };
}) {
  return (
    <ul className="p-2">
      {items.map((item) =>
        item.kind === "link" ? (
          <li key={item.href}>
            <Link href={item.href} onClick={close} className={itemClass}>
              <span className="text-sm font-bold">{item.label}</span>
              <span className="text-xs text-muted">{item.description}</span>
            </Link>
          </li>
        ) : camera ? (
          <li key={item.kind} className="mb-2">
            {/* After a deposit the primary button is 「確認して記録」. */}
            <label
              className={
                item.kind === "camera" && !camera.continuing
                  ? phoneCameraPrimaryClass
                  : phoneSecondaryClass
              }
            >
              <span className="flex items-center gap-2 text-sm font-bold">
                {item.kind === "camera" ? <NavIcon name="camera" className="size-5" /> : null}
                {item.kind === "photos"
                  ? item.label
                  : camera.capturing
                    ? "保存中…"
                    : camera.continuing
                      ? "続けて撮る"
                      : item.label}
              </span>
              <input
                type="file"
                {...(item.kind === "camera" ? PHONE_CAMERA_INPUT : PHONE_PHOTOS_INPUT)}
                className="sr-only"
                disabled={camera.capturing}
                onChange={item.kind === "camera" ? camera.onCapture : camera.onSelect}
              />
            </label>
          </li>
        ) : null,
      )}
    </ul>
  );
}

/** Desktop disclosure below the trigger and a modal sheet on phones. */
export function CreateMenu({
  variant,
  books = true,
}: {
  variant: "sidebar" | "tab";
  books?: boolean;
}) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [files, setFiles] = useState<DepositedFile[]>([]);
  const cameraBusy = useRef(false);
  const router = useRouter();
  const toast = useToast();

  if (variant === "sidebar" && !books)
    return (
      <Link
        href={evidence.href}
        className={buttonClass({ variant: "primary", className: "mb-2 w-full text-center" })}
      >
        {evidence.label}
      </Link>
    );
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
          <CreateLinks items={createItems("sidebar", books)} close={() => setOpen(false)} />
        </nav>
      </div>
    );
  }

  function closeSheet() {
    if (!cameraBusy.current) dialogRef.current?.close();
  }

  /** One after another; a failure or a duplicate is told for that file and the rest go on. */
  async function deposit(event: ChangeEvent<HTMLInputElement>, source: "camera" | "upload") {
    const chosen = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = "";
    if (!chosen.length || cameraBusy.current) return;
    cameraBusy.current = true;
    setCapturing(true);
    for (const file of chosen) {
      const result = await uploadDocument(file, { source });
      const named = chosen.length > 1 ? `${file.name}: ` : "";
      if (result.outcome === "error") {
        toast(`${named}${result.message}`, { tone: "error" });
        continue;
      }
      if (result.outcome === "duplicate") toast(`${named}保存済みのファイルと同じです`);
      setFiles((previous) => addDeposited(previous, depositedFile(file, result)));
    }
    cameraBusy.current = false;
    setCapturing(false);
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
        onClose={(event) => {
          // A dialog inside this one (写真を消す) closes on its own.
          if (event.target !== event.currentTarget) return;
          setOpen(false);
          if (files.length) router.refresh();
          setFiles([]);
          buttonRef.current?.focus();
        }}
        onCancel={(event) => {
          if (event.target === event.currentTarget && cameraBusy.current) event.preventDefault();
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
        <DepositedEvidence
          files={files}
          saving={capturing}
          onNavigate={closeSheet}
          onDiscarded={(id) => setFiles((previous) => previous.filter((file) => file.id !== id))}
        />
        <CreateLinks
          items={createItems("tab", books && !files.length)}
          close={closeSheet}
          camera={{
            capturing,
            continuing: files.length > 0,
            onCapture: (event) => void deposit(event, "camera"),
            onSelect: (event) => void deposit(event, "upload"),
          }}
        />
      </dialog>
    </>
  );
}
