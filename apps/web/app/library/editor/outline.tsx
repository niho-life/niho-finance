import type { DocHeading } from "./doc-view";

/** Where to go in a long document. Shown from three headings on (40-library §9.5). */
export function DocOutline({
  headings,
  onSelect,
  className = "",
}: {
  headings: readonly DocHeading[];
  onSelect: (index: number) => void;
  className?: string;
}) {
  const top = Math.min(...headings.map((heading) => heading.level));
  return (
    <ul className={`flex flex-col ${className}`}>
      {headings.map((heading, index) => (
        <li key={index}>
          <button
            type="button"
            onClick={() => onSelect(index)}
            className="w-full truncate rounded-md px-2 py-1 text-left text-[13px] text-muted hover:bg-surface-2 hover:text-text max-md:min-h-11"
            style={{ paddingLeft: 8 + (heading.level - top) * 12 }}
          >
            {heading.text || "（空の見出し）"}
          </button>
        </li>
      ))}
    </ul>
  );
}
