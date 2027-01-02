"use client";

import type { OfficeBody, WordDoc } from "@niho-finance/office/types";
import { EditorContent, useEditor, useEditorState, type Editor } from "@tiptap/react";
import type { Command } from "@tiptap/pm/state";
import { useEffect, useImperativeHandle, useRef } from "react";
import { Button } from "@/components/ui/button";
import type { FileEditorProps } from "./file-handle";
import { ToolButton } from "./icons";
import { addRowBelow, pasteIntoCells, removeRow, wordExtensions } from "./word-extensions";
import "./doc.css";
import "./word.css";

/** The text of a Word file, to read and to write (40-library §10.1). */
export function WordEditor({
  name,
  versionId,
  body,
  editable,
  handle,
  onChange,
  onBroken,
}: FileEditorProps & {
  versionId: string;
  body: Extract<OfficeBody, { kind: "word" }>;
  /** The content does not fit the editor: nothing may be written over it. */
  onBroken: () => void;
}) {
  const first = useRef<Editor["state"]["doc"] | null>(null);
  const editor = useEditor({
    extensions: wordExtensions(versionId, body.numbering),
    content: body.doc,
    editable,
    enableContentCheck: true,
    // `**` and `#` are letters in a contract.
    enableInputRules: false,
    enablePasteRules: false,
    immediatelyRender: false,
    editorProps: {
      attributes: {
        class: "library-doc library-word min-h-[40dvh] pb-24",
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": `${name}の本文`,
      },
      handlePaste: (view, _event, slice) => pasteIntoCells(slice)(view.state, view.dispatch),
    },
    onCreate: ({ editor: made }) => {
      first.current = made.state.doc;
    },
    onContentError: onBroken,
    onUpdate: onChange,
  });

  useEffect(() => {
    editor?.setEditable(editable, false);
  }, [editor, editable]);

  useImperativeHandle(
    handle,
    () => ({
      read: () =>
        !editor || !first.current || editor.state.doc.eq(first.current)
          ? null
          : { kind: "word", doc: editor.getJSON() as WordDoc },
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
    [editor],
  );

  if (!editor) return <div className="min-h-[40dvh]" />;
  return (
    <div>
      {editable ? (
        <div className="sticky top-0 z-10 -mx-1 mb-4 border-b border-border bg-surface px-1">
          <Toolbar editor={editor} />
        </div>
      ) : null}
      <EditorContent editor={editor} />
    </div>
  );
}

function Toolbar({ editor }: { editor: Editor }) {
  const now = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive("bold"),
      italic: e.isActive("italic"),
      underline: e.isActive("underline"),
      strike: e.isActive("strike"),
      table: e.isActive("table"),
      undo: e.can().undo(),
      redo: e.can().redo(),
    }),
  });
  const chain = () => editor.chain().focus();
  const run = (command: Command) =>
    chain()
      .command(({ state, dispatch }) => command(state, dispatch))
      .run();
  const rule = <span aria-hidden="true" className="mx-1 h-5 w-px shrink-0 bg-border" />;
  return (
    <div
      role="toolbar"
      aria-label="書式"
      className="flex items-center gap-0.5 py-1.5 max-md:overflow-x-auto max-md:[scrollbar-width:none]"
    >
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
        icon="underline"
        label="下線"
        pressed={now.underline}
        onClick={() => chain().toggleUnderline().run()}
      />
      <ToolButton
        icon="strike"
        label="取り消し線"
        pressed={now.strike}
        onClick={() => chain().toggleStrike().run()}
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
      {now.table ? (
        <>
          {rule}
          <Button size="sm" className="shrink-0 max-md:min-h-11" onClick={() => run(addRowBelow)}>
            下に行を追加
          </Button>
          <Button size="sm" className="shrink-0 max-md:min-h-11" onClick={() => run(removeRow)}>
            行を削除
          </Button>
        </>
      ) : null}
    </div>
  );
}
