"use client";

import type { LibraryTemplate } from "@niho-finance/db/library-body";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState, useTransition, type FormEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { FormField, Input, Textarea } from "@/components/ui/form";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { AccessFields, type AccessOptions, type AccessSetting } from "./access-fields";
import {
  accessAction,
  createDocAction,
  createFolderAction,
  createLinkAction,
  createSheetAction,
  loadAccessAction,
  loadFoldersAction,
  moveAction,
  renameAction,
  trashAction,
} from "./actions";
import type { LibraryResult } from "./types";
import type { Place } from "./uploads";
import { libraryUrl, type LibraryRowView } from "./view";

export type SheetTarget = Pick<
  LibraryRowView,
  "id" | "kind" | "name" | "note" | "url" | "revision"
>;
export type LibraryPanel =
  | { type: "folder" | "link" | "doc" | "sheet" }
  | { type: "edit"; item: SheetTarget }
  | { type: "move" | "access" | "trash"; items: readonly SheetTarget[] }
  | null;

const TITLES = {
  doc: "文書を書く",
  sheet: "表を作る",
  folder: "フォルダを作る",
  link: "リンクを置く",
  edit: "名前と説明",
  move: "移動先",
  access: "閲覧権限",
} as const;
const SUBMITS = {
  doc: "書き始める",
  sheet: "作る",
  folder: "作る",
  link: "置く",
  edit: "保存する",
  move: "移動する",
  access: "保存する",
} as const;

const TEMPLATES: readonly [LibraryTemplate, string][] = [
  ["blank", "白紙"],
  ["minutes", "議事録"],
  ["manual", "手順書"],
  ["rule", "規程"],
];

interface FolderChoice {
  id: string;
  name: string;
  depth: number;
}

/** Every change of a resource: the list and the page of one resource open the same sheets. */
export function LibrarySheets({
  sheet,
  folderId,
  place,
  onClose,
  onDone,
}: {
  sheet: LibraryPanel;
  /** Where a new folder or link goes, and where the moved ones are now. */
  folderId: string | null;
  /** Instead of `folderId`, a folder made only when something is put in it. */
  place?: Place;
  onClose: () => void;
  onDone?: (type: NonNullable<LibraryPanel>["type"]) => void;
}) {
  const id = useId();
  const router = useRouter();
  const toast = useToast();
  const [error, setError] = useState<string | null>(null);
  const [widens, setWidens] = useState<{ names: string[]; run: () => void } | null>(null);
  const [pending, startTransition] = useTransition();
  const [folders, setFolders] = useState<FolderChoice[] | null>(null);
  const [options, setOptions] = useState<AccessOptions | null>(null);
  const [access, setAccess] = useState<AccessSetting | null>(null);
  const type = sheet?.type;
  const ids = sheet && "items" in sheet ? sheet.items.map((item) => item.id).join(" ") : "";

  useEffect(() => {
    let current = true;
    async function load() {
      if (type === "move") {
        const result = await loadFoldersAction();
        if (!current) return;
        if (result.ok) setFolders(result.data);
        else setError(result.error);
      }
      if (type === "access") {
        const result = await loadAccessAction({ ids: ids.split(" ") });
        if (!current) return;
        if (result.ok) {
          setOptions(result.data);
          setAccess(result.data.own);
        } else setError(result.error);
      }
    }
    void load();
    return () => {
      current = false;
      setError(null);
      setFolders(null);
      setOptions(null);
      setAccess(null);
    };
  }, [type, ids]);

  function finish(message: string) {
    if (!sheet) return;
    setWidens(null);
    onDone?.(sheet.type);
    onClose();
    toast(message);
    router.refresh();
  }

  function run<T>(action: (confirmed: boolean) => Promise<LibraryResult<T>>, message: string) {
    function attempt(confirmed: boolean) {
      startTransition(async () => {
        const result = await action(confirmed);
        if (result.ok) return finish(message);
        if ("widens" in result)
          return setWidens({ names: result.widens, run: () => attempt(true) });
        setWidens(null);
        setError(result.error);
      });
    }
    attempt(false);
  }

  async function create<T>(action: (parentId: string | null) => Promise<LibraryResult<T>>) {
    if (!place) return action(folderId);
    const folder = await place();
    return folder.ok ? action(folder.data.id) : folder;
  }

  /** A document or a sheet opens at once, ready to be written. */
  function write(action: () => Promise<LibraryResult<{ id: string }>>) {
    startTransition(async () => {
      const result = await action();
      if (!result.ok) return setError(result.error);
      router.push(libraryUrl(result.data.id, { edit: "1" }));
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!sheet || pending) return;
    setError(null);
    const form = new FormData(event.currentTarget);
    const text = (name: string) => {
      const value = form.get(name);
      return typeof value === "string" ? value.trim() : "";
    };
    const name = text("name");
    switch (sheet.type) {
      case "folder":
        return run(
          () => create((parentId) => createFolderAction({ parentId, name })),
          "フォルダを作りました",
        );
      case "doc": {
        const template = text("template") as LibraryTemplate;
        return write(() => create((parentId) => createDocAction({ parentId, name, template })));
      }
      case "sheet":
        return write(() => create((parentId) => createSheetAction({ parentId, name })));
      case "link":
        return run(
          () => create((parentId) => createLinkAction({ parentId, name, url: text("url") })),
          "リンクを置きました",
        );
      case "edit": {
        const { item } = sheet;
        return run(
          () =>
            renameAction({
              id: item.id,
              name,
              note: text("note"),
              url: item.kind === "link" ? text("url") : null,
              revision: item.revision,
            }),
          "保存しました",
        );
      }
      case "move": {
        const target = form.get("parentId");
        if (typeof target !== "string") return setError("移動先を選んでください");
        return run(
          (confirmed) => moveAction({ ids: ids.split(" "), parentId: target || null, confirmed }),
          "移動しました",
        );
      }
      case "access":
        return run(
          (confirmed) => accessAction({ ids: ids.split(" "), access, confirmed }),
          "閲覧権限を保存しました",
        );
      case "trash":
        return;
    }
  }

  const count = sheet && "items" in sheet ? sheet.items.length : 1;
  const ready = type === "move" ? folders !== null : type === "access" ? options !== null : true;
  return (
    <>
      <Sheet
        open={sheet !== null && sheet.type !== "trash"}
        onClose={onClose}
        title={sheet && sheet.type !== "trash" ? TITLES[sheet.type] : ""}
        description={
          sheet && "items" in sheet
            ? count === 1
              ? sheet.items[0]!.name
              : `${count} 件`
            : undefined
        }
        footer={
          sheet && sheet.type !== "trash" ? (
            <Button
              type="submit"
              form={`${id}-form`}
              variant="primary"
              className="w-full"
              aria-disabled={pending || !ready}
            >
              {pending ? "処理中…" : SUBMITS[sheet.type]}
            </Button>
          ) : null
        }
      >
        <form id={`${id}-form`} onSubmit={submit} noValidate className="flex flex-col gap-4">
          {sheet ? (
            <Body
              id={id}
              sheet={sheet}
              folderId={folderId}
              folders={folders}
              access={
                options ? (
                  <AccessFields options={options} value={access} onChange={setAccess} />
                ) : null
              }
            />
          ) : null}
          {error && !widens ? (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          ) : null}
        </form>
      </Sheet>
      <ConfirmDialog
        open={widens !== null}
        title={`${widens?.names.length ?? 0} 人が新しく閲覧できるようになります`}
        confirmLabel={type === "move" ? "移動する" : "保存する"}
        pending={pending}
        onConfirm={() => widens?.run()}
        onCancel={() => setWidens(null)}
      >
        <p>{widens?.names.join("、")}</p>
      </ConfirmDialog>
      <ConfirmDialog
        open={sheet?.type === "trash"}
        title={
          count === 1 && sheet && "items" in sheet
            ? `「${sheet.items[0]!.name}」をゴミ箱に入れますか`
            : `${count} 件をゴミ箱に入れますか`
        }
        confirmLabel="ゴミ箱に入れる"
        pending={pending}
        error={sheet?.type === "trash" ? error : null}
        onConfirm={() => run(() => trashAction({ ids: ids.split(" ") }), "ゴミ箱に入れました")}
        onCancel={onClose}
      >
        {sheet?.type === "trash" && sheet.items.some((item) => item.kind === "folder") ? (
          <p>フォルダの中の資料も一緒に入ります。</p>
        ) : null}
      </ConfirmDialog>
    </>
  );
}

function Body({
  id,
  sheet,
  folderId,
  folders,
  access,
}: {
  id: string;
  sheet: NonNullable<LibraryPanel>;
  folderId: string | null;
  folders: readonly FolderChoice[] | null;
  access: ReactNode;
}) {
  if (sheet.type === "trash") return null;
  if (sheet.type === "access") return access ?? <Loading />;
  if (sheet.type === "move") {
    if (!folders) return <Loading />;
    const moving = new Set(sheet.items.map((item) => item.id));
    const places = [{ id: "", name: "資料", depth: 0 }, ...folders]
      .map((place) => ({ ...place, depth: place.id ? place.depth + 1 : 0 }))
      .filter((place) => !moving.has(place.id));
    return (
      <fieldset className="flex flex-col">
        <legend className="sr-only">移動先</legend>
        {places.map(({ id: place, name, depth }) => {
          const here = place === (folderId ?? "");
          return (
            <label
              key={place}
              style={{ paddingLeft: `${depth * 1.25}rem` }}
              className={`flex min-h-11 items-center gap-3 border-b border-border text-[14px] ${here ? "text-muted" : "cursor-pointer"}`}
            >
              <input
                type="radio"
                name="parentId"
                value={place}
                disabled={here}
                className="size-4 shrink-0 accent-[var(--primary)]"
              />
              <span className="min-w-0 flex-1 break-words">{name}</span>
              {here ? <span className="text-[12px]">いまの場所</span> : null}
            </label>
          );
        })}
      </fieldset>
    );
  }
  const item = sheet.type === "edit" ? sheet.item : null;
  const link = sheet.type === "link" || item?.kind === "link";
  return (
    <>
      {link ? (
        <FormField label="URL" htmlFor={`${id}-url`} required>
          <Input
            id={`${id}-url`}
            name="url"
            type="url"
            inputMode="url"
            placeholder="https://"
            defaultValue={item?.url ?? ""}
          />
        </FormField>
      ) : null}
      <FormField label="名前" htmlFor={`${id}-name`} required>
        <Input id={`${id}-name`} name="name" maxLength={200} defaultValue={item?.name ?? ""} />
      </FormField>
      {sheet.type === "doc" ? (
        <fieldset>
          <legend className="mb-1 text-[12px] font-bold text-muted">見本</legend>
          <div className="grid grid-cols-2 gap-2">
            {TEMPLATES.map(([value, label]) => (
              <label
                key={value}
                className="flex min-h-11 cursor-pointer items-center gap-2 rounded-control border border-border-2 px-3 text-[14px] has-checked:border-primary has-checked:bg-primary-soft"
              >
                <input
                  type="radio"
                  name="template"
                  value={value}
                  defaultChecked={value === "blank"}
                  className="size-4 accent-[var(--primary)]"
                />
                {label}
              </label>
            ))}
          </div>
        </fieldset>
      ) : null}
      {item ? (
        <FormField label="説明" htmlFor={`${id}-note`}>
          <Textarea id={`${id}-note`} name="note" maxLength={2000} defaultValue={item.note} />
        </FormField>
      ) : null}
    </>
  );
}

function Loading() {
  return (
    <p role="status" className="text-sm text-muted">
      読み込み中…
    </p>
  );
}

/** After the folder one is in went to the trash, its parent is the place to be. */
export function parentUrl(path: readonly { id: string }[]) {
  return libraryUrl(path.at(-1)?.id ?? null);
}
