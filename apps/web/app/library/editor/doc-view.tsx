import type { LibraryDoc, LibraryDocNode } from "@niho-finance/db/library-body";
import { Fragment, type ReactNode } from "react";
import "./doc.css";

export interface DocHeading {
  level: number;
  text: string;
}

const textOf = (node: LibraryDocNode): string =>
  node.text ?? (node.content ?? []).map(textOf).join("");

/** The headings in reading order; the nth one is the nth `h1, h2, h3` on the page. */
export function docHeadings(node: LibraryDocNode): DocHeading[] {
  if (node.type === "heading")
    return [{ level: Number(node.attrs?.level ?? 1), text: textOf(node).trim() }];
  return (node.content ?? []).flatMap(docHeadings);
}

export function libraryImageUrl(itemId: string, imageId: string) {
  return `/library/${itemId}/image/${imageId}`;
}

/** The document as plain elements. Only the parts named here are ever drawn (40-library §9.1). */
export function DocView({ doc, itemId }: { doc: LibraryDoc; itemId: string }) {
  return <div className="library-doc">{children(doc, itemId)}</div>;
}

function children(node: LibraryDocNode, itemId: string): ReactNode {
  return (node.content ?? []).map((child, index) => (
    // The content never changes while it is read: the place is a stable key.
    <Fragment key={index}>{draw(child, itemId)}</Fragment>
  ));
}

function draw(node: LibraryDocNode, itemId: string): ReactNode {
  const inner = children(node, itemId);
  const attrs = node.attrs ?? {};
  switch (node.type) {
    case "text":
      return marked(node);
    case "hardBreak":
      return <br />;
    case "paragraph":
      // An empty line the person left stays as one line.
      return <p>{node.content?.length ? inner : <br />}</p>;
    case "heading": {
      const Tag = attrs.level === 3 ? "h3" : attrs.level === 2 ? "h2" : "h1";
      return <Tag>{inner}</Tag>;
    }
    case "bulletList":
      return <ul>{inner}</ul>;
    case "orderedList":
      return <ol start={Number(attrs.start ?? 1)}>{inner}</ol>;
    case "listItem":
      return <li>{inner}</li>;
    case "taskList":
      return <ul data-type="taskList">{inner}</ul>;
    case "taskItem":
      return (
        <li>
          <label>
            <input
              type="checkbox"
              checked={attrs.checked === true}
              disabled
              readOnly
              aria-label={textOf(node).slice(0, 80) || "チェック"}
            />
          </label>
          <div>{inner}</div>
        </li>
      );
    case "blockquote":
      return <blockquote>{inner}</blockquote>;
    case "horizontalRule":
      return <hr />;
    case "image":
      return (
        // eslint-disable-next-line @next/next/no-img-element -- a private file behind a signed URL
        <img
          src={libraryImageUrl(itemId, String(attrs.id))}
          alt={typeof attrs.alt === "string" ? attrs.alt : ""}
          loading="lazy"
        />
      );
    case "table":
      return (
        <div className="tableWrapper">
          <table>
            <tbody>{inner}</tbody>
          </table>
        </div>
      );
    case "tableRow":
      return <tr>{inner}</tr>;
    case "tableHeader":
      return <th {...span(attrs)}>{inner}</th>;
    case "tableCell":
      return <td {...span(attrs)}>{inner}</td>;
    default:
      return inner;
  }
}

function span(attrs: Record<string, unknown>) {
  const widths = Array.isArray(attrs.colwidth) ? attrs.colwidth.map(Number) : [];
  const width = widths.reduce((sum, value) => sum + value, 0);
  return {
    colSpan: Number(attrs.colspan ?? 1),
    rowSpan: Number(attrs.rowspan ?? 1),
    style: width ? { width, minWidth: width } : undefined,
  };
}

function marked(node: LibraryDocNode): ReactNode {
  return (node.marks ?? []).reduce<ReactNode>((inner, mark) => {
    if (mark.type === "bold") return <strong>{inner}</strong>;
    if (mark.type === "italic") return <em>{inner}</em>;
    if (mark.type === "strike") return <s>{inner}</s>;
    if (mark.type !== "link") return inner;
    const href = String(mark.attrs?.href ?? "");
    return href.startsWith("/") ? (
      <a href={href}>{inner}</a>
    ) : (
      <a href={href} target="_blank" rel="noreferrer">
        {inner}
      </a>
    );
  }, node.text);
}
