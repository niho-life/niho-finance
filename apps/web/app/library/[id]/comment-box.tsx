"use client";

import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";

export interface Person {
  id: string;
  name: string;
}

/** The name being typed after `@`, just before the caret. */
function typedName(text: string) {
  const match = /[@＠]([^\s@＠]{0,20})$/u.exec(text);
  return match ? { from: match.index, query: match[1]!.toLowerCase() } : null;
}

/** Writes one comment: new, a reply, or a change to one's own. */
export function CommentBox({
  label,
  submit,
  people,
  initial,
  pending,
  focus = false,
  above,
  onSubmit,
  onCancel,
}: {
  label: string;
  submit: string;
  people: readonly Person[];
  initial?: { body: string; mentions: readonly Person[] };
  pending: boolean;
  focus?: boolean;
  /** What it is about, e.g. the selected words. */
  above?: ReactNode;
  /** Resolves to true when it was kept: the box is emptied. */
  onSubmit: (body: string, mentions: string[]) => Promise<boolean>;
  onCancel?: () => void;
}) {
  const id = useId();
  const input = useRef<HTMLTextAreaElement>(null);
  const [body, setBody] = useState(initial?.body ?? "");
  const [chosen, setChosen] = useState<readonly Person[]>(initial?.mentions ?? []);
  const [caret, setCaret] = useState(-1);
  const [index, setIndex] = useState(0);
  const typed = caret < 0 ? null : typedName(body.slice(0, caret));
  const choices = typed
    ? people.filter(({ name }) => name.toLowerCase().includes(typed.query)).slice(0, 6)
    : [];
  const at = Math.min(index, choices.length - 1);

  function choose(person: Person) {
    if (!typed) return;
    const name = `@${person.name} `;
    const next = typed.from + name.length;
    setBody(body.slice(0, typed.from) + name + body.slice(caret));
    setChosen([...chosen.filter((row) => row.id !== person.id), person]);
    setCaret(-1);
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(next, next);
    });
  }

  async function send() {
    if (pending || !body.trim()) return;
    // Someone called before may no longer be able to open it.
    const mentions = chosen
      .filter(({ id, name }) => people.some((row) => row.id === id) && body.includes(`@${name}`))
      .map((row) => row.id);
    if (!(await onSubmit(body.trim(), mentions))) return;
    setBody("");
    setChosen([]);
    setCaret(-1);
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    // Enter and the arrows belong to the Japanese input until the word is settled.
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      return void send();
    }
    const person = choices[at];
    if (!person) return;
    if (event.key === "ArrowDown") setIndex((at + 1) % choices.length);
    else if (event.key === "ArrowUp") setIndex((at + choices.length - 1) % choices.length);
    else if (event.key === "Enter" || event.key === "Tab") choose(person);
    else if (event.key === "Escape") setCaret(-1);
    else return;
    event.preventDefault();
    event.stopPropagation();
  }

  return (
    <form
      className="flex min-w-0 flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      {above}
      <textarea
        ref={input}
        value={body}
        rows={initial ? 3 : 2}
        maxLength={2000}
        placeholder={label}
        aria-label={label}
        aria-autocomplete="list"
        aria-controls={choices.length ? `${id}-people` : undefined}
        aria-activedescendant={choices.length ? `${id}-${at}` : undefined}
        // Opened by pressing a button that asks for writing.
        autoFocus={focus}
        onChange={(event) => {
          setBody(event.target.value);
          setCaret(event.target.selectionStart);
          setIndex(0);
        }}
        onBlur={() => setCaret(-1)}
        onKeyDown={onKeyDown}
        className="field-sizing-content max-h-60 w-full rounded-lg border border-border-2 bg-surface px-3 py-2 text-sm max-md:text-base"
      />
      {choices.length ? (
        <ul
          id={`${id}-people`}
          role="listbox"
          aria-label="名前で呼ぶ"
          className="overflow-hidden rounded-lg border border-border shadow-raised"
        >
          {choices.map((person, place) => (
            <li
              key={person.id}
              id={`${id}-${place}`}
              role="option"
              aria-selected={place === at}
              // Before the blur of the box, which closes this list.
              onPointerDown={(event) => {
                event.preventDefault();
                choose(person);
              }}
              className={`cursor-pointer truncate px-3 py-2 text-sm max-md:min-h-11 max-md:content-center ${place === at ? "bg-surface-2 font-bold" : ""}`}
            >
              {person.name}
            </li>
          ))}
        </ul>
      ) : null}
      {body.trim() || onCancel ? (
        <div className="flex justify-end gap-1.5">
          {onCancel ? (
            <Button
              variant="ghost"
              size="sm"
              className="max-md:min-h-11"
              disabled={pending}
              onClick={onCancel}
            >
              キャンセル
            </Button>
          ) : null}
          <Button
            type="submit"
            variant="primary"
            size="sm"
            className="max-md:min-h-11"
            disabled={pending || !body.trim()}
          >
            {submit}
          </Button>
        </div>
      ) : null}
    </form>
  );
}
