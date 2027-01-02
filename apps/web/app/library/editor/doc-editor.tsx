"use client";

import type { LibraryDoc } from "@niho-finance/db/library-body";
import { EditorContent, useEditor, useEditorState, type Editor } from "@tiptap/react";
import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type FormEvent,
  type MouseEvent,
  type Ref,
} from "react";
import { Button } from "@/components/ui/button";
import { LIBRARY_IMAGE_TYPES, uploadLibraryImage } from "@/lib/library/image-client";
import type { BodyHandle } from "./body-handle";
import { docExtensions, linkOf } from "./doc-extensions";
import { docHeadings, DocView, type DocHeading } from "./doc-view";
import { ToolButton } from "./icons";
import { Popup, PopupItem } from "./popup";
import { SlashMenu } from "./slash-menu";

const docOf = (editor: Editor) => editor.getJSON() as LibraryDoc;

/** Writes a document (40-library §9.5). The page around it saves and ends the editing. */
export function DocEditor({
  itemId,
  name,
  initial,
  fresh,
  locked,
  handle,
  onChange,
  onHeadings,
}: {
  itemId: string;
  name: string;
  initial: LibraryDoc;
  /** Just made. */
  fresh: boolean;
  /** Someone took over: what was written stays on the screen, to be copied. */
  locked: boolean;
  handle: Ref<BodyHandle>;
  onChange: () => void;
  onHeadings: (headings: DocHeading[]) => void;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const [sending, setSending] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const editor = useEditor({
    extensions: docExtensions(itemId),
    content: initial,
    // An editor made while rendering destroys itself unless it is on the screen 1 ms later, which a
    // slow device does not manage.
    immediatelyRender: false,
    editorProps: {
      attributes: {
        class: "library-doc min-h-[50dvh] pb-24",
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": `${name}の本文`,
      },
      handlePaste: (_view, event) => {
        // A copied range of a spreadsheet brings a picture too: its text is what people want.
        if (event.clipboardData?.types.includes("text/html")) return false;
        return addImages([...(event.clipboardData?.files ?? [])]);
      },
      handleDrop: (view, event, _slice, moved) => {
        if (moved || !event.dataTransfer?.files.length) return false;
        event.preventDefault();
        const at = view.posAtCoords({ left: event.clientX, top: event.clientY });
        return addImages([...event.dataTransfer.files], at?.pos);
      },
    },
    onUpdate: onChange,
  });

  function addImages(files: readonly File[], at?: number) {
    if (!files.length) return false;
    setError(null);
    setSending((count) => count + files.length);
    void (async () => {
      for (const file of files) {
        const result = await uploadLibraryImage(file, itemId);
        setSending((count) => count - 1);
        if (!result.ok) setError(result.error);
        else if (editor && !editor.isDestroyed)
          editor
            .chain()
            .focus()
            .insertContentAt(at ?? editor.state.selection.to, {
              type: "image",
              attrs: { id: result.id, alt: "" },
            })
            .run();
      }
    })();
    return true;
  }

  useImperativeHandle(
    handle,
    () => ({
      // The editor's attributes have no prototype, and a server action drops such objects.
      read: () => (editor ? structuredClone(docOf(editor)) : initial),
      copy: async () => {
        if (!editor) return;
        await navigator.clipboard.write([
          new ClipboardItem({
            "text/html": new Blob([editor.getHTML()], { type: "text/html" }),
            "text/plain": new Blob([editor.getText()], { type: "text/plain" }),
          }),
        ]);
      },
    }),
    [editor, initial],
  );

  useEffect(() => {
    editor?.setEditable(!locked, false);
  }, [editor, locked]);

  // A document just made is written at once, from its first empty line.
  useEffect(() => {
    if (!fresh || !editor) return;
    let place: number | null = null;
    editor.state.doc.descendants((node, pos) => {
      if (place === null && node.type.name === "paragraph" && !node.childCount) place = pos + 1;
      return place === null;
    });
    editor.commands.focus(place ?? "start");
  }, [editor, fresh]);

  const headings = useEditorState({
    editor,
    selector: ({ editor: now }) => (now ? docHeadings(docOf(now)) : null),
  });
  useEffect(() => {
    if (headings) onHeadings(headings);
  }, [headings, onHeadings]);

  if (!editor) return <DocView doc={initial} itemId={itemId} />;
  return (
    <div>
      {locked ? null : (
        <div className="sticky top-0 z-10 -mx-1 mb-4 border-b border-border bg-surface px-1">
          <Toolbar editor={editor} onImage={() => picker.current?.click()} />
        </div>
      )}
      <input
        ref={picker}
        type="file"
        accept={LIBRARY_IMAGE_TYPES.join(",")}
        multiple
        hidden
        aria-label="入れる画像"
        onChange={(event) => {
          const files = [...(event.currentTarget.files ?? [])];
          event.currentTarget.value = "";
          addImages(files);
        }}
      />
      <p role="status" className={sending ? "mb-3 text-sm text-muted" : "sr-only"}>
        {sending ? `画像を置いています（残り ${sending}）` : ""}
      </p>
      {error ? (
        <p role="alert" className="mb-3 text-sm font-bold text-danger">
          {error}
        </p>
      ) : null}
      <SlashMenu editor={editor} onImage={() => picker.current?.click()}>
        <EditorContent editor={editor} />
      </SlashMenu>
    </div>
  );
}

const LINES = [
  ["0", "本文"],
  ["1", "大見出し"],
  ["2", "中見出し"],
  ["3", "小見出し"],
] as const;

const PANELS = { link: "リンク", table: "表", image: "画像" } as const;

function Toolbar({ editor, onImage }: { editor: Editor; onImage: () => void }) {
  const now = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      level: e.isActive("heading") ? String(e.getAttributes("heading").level) : "0",
      bold: e.isActive("bold"),
      italic: e.isActive("italic"),
      strike: e.isActive("strike"),
      bullet: e.isActive("bulletList"),
      ordered: e.isActive("orderedList"),
      check: e.isActive("taskList"),
      quote: e.isActive("blockquote"),
      link: e.isActive("link"),
      table: e.isActive("table"),
      image: e.isActive("image"),
      undo: e.can().undo(),
      redo: e.can().redo(),
    }),
  });
  const [panel, setPanel] = useState<{
    kind: "link" | "table" | "image";
    at: { left: number; top: number };
  } | null>(null);
  const close = () => setPanel(null);
  /** Opens under its button, so what is written never moves. */
  const open = (kind: "link" | "table" | "image", event: MouseEvent<HTMLElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    setPanel({ kind, at: { left: box.left, top: box.bottom + 6 } });
  };
  const chain = () => editor.chain().focus();
  const rule = <span aria-hidden="true" className="mx-1 h-5 w-px shrink-0 bg-border" />;

  return (
    <>
      <div
        role="toolbar"
        aria-label="書式"
        className="flex items-center gap-0.5 py-1.5 max-md:overflow-x-auto max-md:[scrollbar-width:none] md:flex-wrap"
      >
        <select
          aria-label="行の種類"
          value={now.level}
          onChange={(event) => {
            const level = Number(event.currentTarget.value);
            if (level === 1 || level === 2 || level === 3) chain().setHeading({ level }).run();
            else chain().setParagraph().run();
          }}
          className="control !w-28 shrink-0 !py-1 !text-[13px] font-bold max-md:min-h-11"
        >
          {LINES.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        {rule}
        <ToolButton
          icon="bullet"
          label="箇条書き"
          pressed={now.bullet}
          onClick={() => chain().toggleBulletList().run()}
        />
        <ToolButton
          icon="check"
          label="チェック"
          pressed={now.check}
          onClick={() => chain().toggleTaskList().run()}
        />
        <ToolButton
          icon="image"
          label="画像"
          pressed={now.image}
          onClick={(event) => (now.image ? open("image", event) : onImage())}
        />
        <ToolButton
          icon="table"
          label="表"
          pressed={now.table}
          onClick={(event) => {
            if (now.table) open("table", event);
            else chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run();
          }}
        />
        <ToolButton
          icon="bold"
          label="太字"
          pressed={now.bold}
          onClick={() => chain().toggleBold().run()}
        />
        <ToolButton
          icon="italic"
          label="斜体"
          pressed={now.italic}
          onClick={() => chain().toggleItalic().run()}
        />
        <ToolButton
          icon="strike"
          label="取り消し線"
          pressed={now.strike}
          onClick={() => chain().toggleStrike().run()}
        />
        <ToolButton
          icon="link"
          label="リンク"
          pressed={now.link}
          onClick={(event) => open("link", event)}
        />
        {rule}
        <ToolButton
          icon="ordered"
          label="番号付き"
          pressed={now.ordered}
          onClick={() => chain().toggleOrderedList().run()}
        />
        <ToolButton
          icon="quote"
          label="引用"
          pressed={now.quote}
          onClick={() => chain().toggleBlockquote().run()}
        />
        <ToolButton
          icon="rule"
          label="区切り線"
          onClick={() => chain().setHorizontalRule().run()}
        />
        {rule}
        <ToolButton
          icon="undo"
          label="元に戻す"
          disabled={!now.undo}
          onClick={() => chain().undo().run()}
        />
        <ToolButton
          icon="redo"
          label="やり直す"
          disabled={!now.redo}
          onClick={() => chain().redo().run()}
        />
      </div>
      {panel ? (
        <Popup label={PANELS[panel.kind]} at={panel.at} onClose={close}>
          {panel.kind === "link" ? (
            <LinkPanel editor={editor} onClose={close} />
          ) : panel.kind === "table" ? (
            <TablePanel editor={editor} onClose={close} />
          ) : (
            <ImagePanel editor={editor} onClose={close} />
          )}
        </Popup>
      ) : null}
    </>
  );
}

function LinkPanel({ editor, onClose }: { editor: Editor; onClose: () => void }) {
  const now = String(editor.getAttributes("link").href ?? "");
  const [error, setError] = useState<string | null>(null);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const typed = new FormData(event.currentTarget).get("href");
    const href = linkOf(typeof typed === "string" ? typed : "");
    if (!href) return setError("https:// で始まるアドレスを入れてください");
    if (editor.state.selection.empty && !now)
      editor
        .chain()
        .focus()
        .insertContent({ type: "text", text: href, marks: [{ type: "link", attrs: { href } }] })
        .run();
    else editor.chain().focus().extendMarkRange("link").setLink({ href }).run();
    onClose();
  }

  return (
    <form onSubmit={submit} className="grid gap-2">
      <input
        name="href"
        data-focus
        defaultValue={now}
        placeholder="https://"
        aria-label="リンク先"
        aria-invalid={error ? true : undefined}
        className="control"
      />
      {error ? (
        <p role="alert" className="text-[12px] font-bold text-danger">
          {error}
        </p>
      ) : null}
      <Button type="submit" size="sm" variant="primary" className="max-md:min-h-11">
        リンクを付ける
      </Button>
      {now ? (
        <Button
          size="sm"
          className="max-md:min-h-11"
          onClick={() => {
            editor.chain().focus().extendMarkRange("link").unsetLink().run();
            onClose();
          }}
        >
          リンクを外す
        </Button>
      ) : null}
    </form>
  );
}

/** What can be done with the table the caret is in. It stays open, to add three rows at once. */
function TablePanel({ editor, onClose }: { editor: Editor; onClose: () => void }) {
  const now = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      merge: e.can().mergeCells(),
      split: e.can().splitCell(),
    }),
  });
  const chain = () => editor.chain().focus();
  return (
    <>
      <PopupItem onClick={() => chain().addRowAfter().run()}>下に行を足す</PopupItem>
      <PopupItem onClick={() => chain().addColumnAfter().run()}>右に列を足す</PopupItem>
      <PopupItem onClick={() => chain().deleteRow().run()}>行を削除</PopupItem>
      <PopupItem onClick={() => chain().deleteColumn().run()}>列を削除</PopupItem>
      {now.merge ? (
        <PopupItem onClick={() => chain().mergeCells().run()}>セルをまとめる</PopupItem>
      ) : null}
      {now.split ? (
        <PopupItem onClick={() => chain().splitCell().run()}>セルを分ける</PopupItem>
      ) : null}
      <PopupItem onClick={() => chain().toggleHeaderRow().run()}>見出しの行を切り替える</PopupItem>
      <PopupItem
        onClick={() => {
          chain().deleteTable().run();
          onClose();
        }}
      >
        表を削除
      </PopupItem>
    </>
  );
}

function ImagePanel({ editor, onClose }: { editor: Editor; onClose: () => void }) {
  return (
    <div className="grid gap-2">
      <input
        data-focus
        aria-label="画像の説明"
        placeholder="画像の説明"
        defaultValue={String(editor.getAttributes("image").alt ?? "")}
        onChange={(event) =>
          editor.commands.updateAttributes("image", { alt: event.currentTarget.value })
        }
        className="control"
      />
      <Button
        size="sm"
        className="max-md:min-h-11"
        onClick={() => {
          editor.chain().focus().deleteSelection().run();
          onClose();
        }}
      >
        画像を削除
      </Button>
    </div>
  );
}
