import type { MouseEvent, ReactNode } from "react";

const SHAPES = {
  bold: <path d="M7 5h6a3.5 3.5 0 0 1 0 7H7zM7 12h7a3.5 3.5 0 0 1 0 7H7z" />,
  italic: <path d="M10 5h8M6 19h8M14 5l-4 14" />,
  underline: <path d="M7 4v7a5 5 0 0 0 10 0V4M5 20h14" />,
  strike: (
    <path d="M4 12h16M16.5 7.5C16 5.8 14.2 5 12 5c-2.6 0-4.5 1.2-4.5 3.2M7 16c.4 2 2.4 3 5 3 2.8 0 4.8-1.3 4.8-3.4 0-.6-.2-1.1-.5-1.6" />
  ),
  bullet: <path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01" />,
  ordered: (
    <path d="M10 6h10M10 12h10M10 18h10M4 4.5 5.5 4v4.5M4 15.5c0-.8.7-1.3 1.4-1.3.8 0 1.4.5 1.4 1.2 0 1.1-2.8 2.4-2.8 3.6h2.9" />
  ),
  check: <path d="M4 5h5v5H4zM4 14h5v5H4zM13 7.5h7M13 16.5h7M5.2 7.5l1 1 1.8-2" />,
  quote: <path d="M5 7h5v5c0 2.5-1.5 4-4 4.5M14 7h5v5c0 2.5-1.5 4-4 4.5" />,
  table: <path d="M4 5h16v14H4zM4 10h16M4 14.5h16M10 5v14" />,
  image: <path d="M4 5h16v14H4zM4 16l4.5-4.5 4 4 2.5-2.5 5 5M15 9.2h.01" />,
  link: (
    <path d="M10 14a4 4 0 0 0 5.7 0l3-3A4 4 0 0 0 13 5.3l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3A4 4 0 0 0 11 18.7l1-1" />
  ),
  rule: <path d="M4 12h16" />,
  heading: <path d="M6 5v14M18 5v14M6 12h12" />,
  text: <path d="M5 6h14M12 6v13" />,
  undo: <path d="M8 5 4 9l4 4M4 9h10a5.5 5.5 0 0 1 0 11h-3" />,
  redo: <path d="m16 5 4 4-4 4M20 9H10a5.5 5.5 0 0 0 0 11h3" />,
  plus: <path d="M12 5v14M5 12h14" />,
  down: <path d="m6 9 6 6 6-6" />,
  filter: <path d="M4 6h16M7 12h10M10 18h4" />,
  calendar: <path d="M4 6h16v14H4zM4 10.5h16M8 3.5V7M16 3.5V7" />,
  number: <path d="M9 4 7 20M17 4l-2 16M4 9h16M3.5 15h16" />,
  select: <path d="M5 4h14v16H5zM8.5 10.5 12 14l3.5-3.5" />,
} satisfies Record<string, ReactNode>;

export type EditorIconName = keyof typeof SHAPES;

export function EditorIcon({
  name,
  className = "size-[18px]",
}: {
  name: EditorIconName;
  className?: string;
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      className={`shrink-0 ${className}`}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {SHAPES[name]}
    </svg>
  );
}

/** A tool of the bar above a document or a sheet. */
export function ToolButton({
  icon,
  label,
  pressed,
  disabled = false,
  onClick,
}: {
  icon: EditorIconName;
  label: string;
  pressed?: boolean;
  disabled?: boolean;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={pressed}
      disabled={disabled}
      // The caret stays where the person is writing.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      className={`inline-flex size-9 shrink-0 items-center justify-center rounded-lg disabled:opacity-35 max-md:size-11 ${
        pressed ? "bg-primary-soft text-primary-ink" : "text-text enabled:hover:bg-surface-2"
      }`}
    >
      <EditorIcon name={icon} />
    </button>
  );
}
