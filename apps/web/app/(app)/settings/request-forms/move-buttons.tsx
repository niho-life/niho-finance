export function moved<T>(rows: readonly T[], from: number, to: number): T[] {
  const next = [...rows];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

/** Up and down, for a list whose order the company decides. */
export function MoveButtons({
  name,
  index,
  count,
  disabled = false,
  onMove,
}: {
  name: string;
  index: number;
  count: number;
  disabled?: boolean;
  onMove: (to: number) => void;
}) {
  return (
    <span className="inline-flex">
      {(
        [
          [-1, "上へ", "m4.5 9.5 3.5-3.5 3.5 3.5"],
          [1, "下へ", "m4.5 6.5 3.5 3.5 3.5-3.5"],
        ] as const
      ).map(([step, label, path]) => (
        <button
          key={step}
          type="button"
          aria-label={`${name}を${label}`}
          disabled={disabled || index + step < 0 || index + step >= count}
          onClick={() => onMove(index + step)}
          className="inline-flex size-8 items-center justify-center rounded-lg text-muted hover:bg-black/5 hover:text-text disabled:pointer-events-none disabled:text-muted-2 max-md:size-11"
        >
          <svg
            viewBox="0 0 16 16"
            className="size-4"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d={path} />
          </svg>
        </button>
      ))}
    </span>
  );
}
