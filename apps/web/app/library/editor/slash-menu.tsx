"use client";

import { useEditorState, type Editor } from "@tiptap/react";
import { useState, type KeyboardEvent, type ReactNode } from "react";
import { EditorIcon, type EditorIconName } from "./icons";

interface Part {
  label: string;
  icon: EditorIconName;
  /** Other words that find it. */
  words: string;
  run: (editor: Editor) => void;
}

const heading = (level: 1 | 2 | 3) => (editor: Editor) =>
  void editor.chain().focus().setHeading({ level }).run();

const PARTS: readonly Part[] = [
  { label: "大見出し", icon: "heading", words: "おおみだし h1 1", run: heading(1) },
  { label: "中見出し", icon: "heading", words: "なかみだし みだし h2 2", run: heading(2) },
  { label: "小見出し", icon: "heading", words: "こみだし h3 3", run: heading(3) },
  {
    label: "箇条書き",
    icon: "bullet",
    words: "かじょうがき ul list",
    run: (editor) => editor.chain().focus().toggleBulletList().run(),
  },
  {
    label: "番号付き",
    icon: "ordered",
    words: "ばんごう ol",
    run: (editor) => editor.chain().focus().toggleOrderedList().run(),
  },
  {
    label: "チェック",
    icon: "check",
    words: "ちぇっく todo やること",
    run: (editor) => editor.chain().focus().toggleTaskList().run(),
  },
  {
    label: "表",
    icon: "table",
    words: "ひょう table",
    run: (editor) =>
      editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
  },
  {
    label: "引用",
    icon: "quote",
    words: "いんよう quote",
    run: (editor) => editor.chain().focus().toggleBlockquote().run(),
  },
  {
    label: "区切り線",
    icon: "rule",
    words: "くぎりせん せん hr line",
    run: (editor) => editor.chain().focus().setHorizontalRule().run(),
  },
];

/** The line being written when it is only `/` and a few letters, e.g. `/みだし`. */
function slashOf(editor: Editor) {
  const { $from, empty } = editor.state.selection;
  if (!empty || !editor.isEditable || $from.parent.type.name !== "paragraph") return null;
  if ($from.parentOffset !== $from.parent.content.size) return null;
  const match = /^[/／]([^\s/／]{0,12})$/.exec($from.parent.textContent);
  return match
    ? { from: $from.start(), to: $from.pos, query: (match[1] ?? "").toLowerCase() }
    : null;
}

/** Wraps the page being written: `/` at the start of a line lists the parts to put in. */
export function SlashMenu({
  editor,
  onImage,
  children,
}: {
  editor: Editor;
  onImage: () => void;
  children: ReactNode;
}) {
  const slash = useEditorState({ editor, selector: ({ editor: now }) => slashOf(now) });
  const [active, setActive] = useState({ query: "", index: 0 });
  const [closed, setClosed] = useState<number | null>(null);
  const [wrapper, setWrapper] = useState<HTMLDivElement | null>(null);

  const parts: readonly Part[] = [
    ...PARTS.slice(0, 7),
    { label: "画像", icon: "image", words: "がぞう しゃしん image", run: onImage },
    ...PARTS.slice(7),
  ];
  const found = slash
    ? parts.filter((part) => part.label.includes(slash.query) || part.words.includes(slash.query))
    : [];
  const open = slash !== null && closed !== slash.from && found.length > 0 && wrapper !== null;
  const index =
    slash && active.query === slash.query ? Math.min(active.index, found.length - 1) : 0;

  function choose(part: Part | undefined) {
    if (!slash || !part) return;
    editor.chain().focus().deleteRange({ from: slash.from, to: slash.to }).run();
    part.run(editor);
  }

  function onKeyDownCapture(event: KeyboardEvent) {
    // The Enter that ends a Japanese conversion belongs to the conversion.
    if (!open || !slash || event.nativeEvent.isComposing || event.keyCode === 229) return;
    const move = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (move)
      setActive({ query: slash.query, index: (index + move + found.length) % found.length });
    else if (event.key === "Enter" || event.key === "Tab") choose(found[index]);
    else if (event.key === "Escape") setClosed(slash.from);
    else return;
    event.preventDefault();
    event.stopPropagation();
  }

  let place: { left: number; top?: number; bottom?: number } = { left: 0 };
  if (open) {
    const caret = editor.view.coordsAtPos(slash.from);
    const box = wrapper.getBoundingClientRect();
    // Near the bottom of the screen it opens upwards.
    const above = caret.bottom + 300 > window.innerHeight && caret.top > 360;
    place = {
      left: Math.max(0, Math.min(caret.left - box.left, box.width - 224)),
      ...(above ? { bottom: box.bottom - caret.top + 6 } : { top: caret.bottom - box.top + 6 }),
    };
  }

  return (
    <div ref={setWrapper} className="relative" onKeyDownCapture={onKeyDownCapture}>
      {children}
      {open ? (
        <ul
          role="listbox"
          aria-label="入れる物"
          className="absolute z-20 max-h-72 w-56 overflow-y-auto rounded-card border border-border bg-surface p-1 shadow-float"
          style={place}
        >
          {found.map((part, at) => (
            <li
              key={part.label}
              role="option"
              aria-selected={at === index}
              ref={at === index ? (row) => row?.scrollIntoView({ block: "nearest" }) : undefined}
              onMouseDown={(event) => event.preventDefault()}
              onMouseMove={() => setActive({ query: slash.query, index: at })}
              onClick={() => choose(part)}
              className={`flex min-h-9 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-sm max-md:min-h-11 ${
                at === index ? "bg-surface-2" : ""
              }`}
            >
              <EditorIcon name={part.icon} className="size-4 text-muted" />
              {part.label}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
