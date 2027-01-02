import { locateQuote, quoteAt, type CommentAnchor } from "@niho-finance/db/library-comment-rules";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

const BLOCK = /^(P|H[1-6]|LI|UL|OL|BLOCKQUOTE|TABLE|TR|TD|TH|DIV|HR)$/;

interface PageText {
  text: string;
  parts: { node: Text; start: number }[];
}

/**
 * The words of a document as one string, a line for each block. It is taken from the page, so
 * reading and writing give the same one.
 */
export function pageText(root: Element): PageText {
  const parts: PageText["parts"] = [];
  let text = "";
  const line = () => {
    if (text && !text.endsWith("\n")) text += "\n";
  };
  const walk = (node: Node) => {
    if (node instanceof Text) {
      if (!node.data) return;
      parts.push({ node, start: text.length });
      text += node.data;
    } else if (node instanceof Element) {
      const block = BLOCK.test(node.tagName);
      if (block || node.tagName === "BR") line();
      node.childNodes.forEach(walk);
      if (block) line();
    }
  };
  walk(root);
  return { text, parts };
}

function rangeAt({ parts }: PageText, { from, to }: { from: number; to: number }) {
  const first = parts.filter(({ start }) => start <= from).at(-1);
  const last = parts.filter(({ start }) => start < to).at(-1);
  if (!first || !last) return null;
  const range = new Range();
  range.setStart(first.node, Math.min(from - first.start, first.node.length));
  range.setEnd(last.node, Math.min(to - last.start, last.node.length));
  return range;
}

/** What is selected on the page, kept with the words around it. */
export function anchorOf(root: Element, range: Range): CommentAnchor | null {
  const page = pageText(root);
  const within = page.parts.filter(({ node }) => range.intersectsNode(node));
  const first = within[0];
  const last = within.at(-1);
  if (!first || !last) return null;
  return quoteAt(
    page.text,
    first.start + (first.node === range.startContainer ? range.startOffset : 0),
    last.start + (last.node === range.endContainer ? range.endOffset : last.node.length),
  );
}

const documentOf = (page: RefObject<HTMLElement | null>) =>
  page.current?.querySelector(".library-doc") ?? null;

function paint(name: string, ranges: readonly Range[]) {
  // Without it the comments still work from their list.
  if (typeof Highlight === "undefined") return;
  if (ranges.length) CSS.highlights.set(name, new Highlight(...ranges));
  else CSS.highlights.delete(name);
}

/** Colors the places the comments are on. The document itself is never changed. */
export function useMarks({
  page,
  marks,
  active,
  onPress,
}: {
  page: RefObject<HTMLElement | null>;
  /** null where the words on the page cannot be marked. */
  marks: readonly { id: string; anchor: CommentAnchor }[] | null;
  active: string | null;
  onPress: (id: string) => void;
}) {
  const ranges = useRef(new Map<string, Range>());
  const press = useRef(onPress);
  /** The ids found on the page, in the order of the page. */
  const [found, setFound] = useState<readonly string[]>([]);

  useEffect(() => {
    press.current = onPress;
  });

  useEffect(() => {
    const root = page.current;
    if (!marks?.length || !root) return;
    const draw = () => {
      const document = documentOf(page);
      const words = document && pageText(document);
      const places = (words ? marks : [])
        .flatMap(({ id, anchor }) => {
          const place = locateQuote(words!.text, anchor);
          const range = place && rangeAt(words!, place);
          return range ? [{ id, range, from: place.from }] : [];
        })
        .sort((a, b) => a.from - b.from);
      ranges.current = new Map(places.map(({ id, range }) => [id, range]));
      paint(
        "library-comment",
        places.filter(({ id }) => id !== active).map(({ range }) => range),
      );
      paint(
        "library-comment-active",
        places.filter(({ id }) => id === active).map(({ range }) => range),
      );
      setFound((before) =>
        before.length === places.length && places.every(({ id }, index) => id === before[index])
          ? before
          : places.map(({ id }) => id),
      );
    };
    let timer = setTimeout(draw);
    const observer = new MutationObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(draw, 300);
    });
    observer.observe(root, { childList: true, subtree: true, characterData: true });
    const click = (event: MouseEvent) => {
      if ((event.target as Element).closest("a, button") || !getSelection()?.isCollapsed) return;
      for (const [id, range] of ranges.current)
        for (const box of range.getClientRects())
          if (
            event.clientX >= box.left &&
            event.clientX <= box.right &&
            event.clientY >= box.top &&
            event.clientY <= box.bottom
          )
            return press.current(id);
    };
    root.addEventListener("click", click);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
      root.removeEventListener("click", click);
      ranges.current = new Map();
      paint("library-comment", []);
      paint("library-comment-active", []);
    };
  }, [page, marks, active]);

  const show = useCallback((id: string) => {
    ranges.current
      .get(id)
      ?.startContainer.parentElement?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, []);

  return { found, show };
}

export interface Picked {
  anchor: CommentAnchor;
  top: number;
  right: number;
}

/** What is selected in the document now, and where a button for it goes. */
export function usePicked(page: RefObject<HTMLElement | null>, enabled: boolean) {
  const [picked, setPicked] = useState<Picked | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setTimeout>;
    const read = () => {
      const selection = getSelection();
      const root = documentOf(page);
      const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
      if (!root || !range || range.collapsed || !root.contains(range.commonAncestorContainer))
        return setPicked(null);
      const anchor = anchorOf(root, range);
      const line = [...range.getClientRects()].at(-1);
      const box = page.current!.getBoundingClientRect();
      setPicked(
        anchor && line
          ? {
              anchor,
              top: line.bottom - box.top + 6,
              right: Math.max(0, Math.min(box.right - line.right, box.width - 120)),
            }
          : null,
      );
    };
    const change = () => {
      clearTimeout(timer);
      timer = setTimeout(read, 150);
    };
    document.addEventListener("selectionchange", change);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("selectionchange", change);
    };
  }, [page, enabled]);
  return enabled ? picked : null;
}
