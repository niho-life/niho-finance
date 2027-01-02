import { TaskItem, TaskList } from "@tiptap/extension-list";
import { TableKit } from "@tiptap/extension-table";
import { Placeholder } from "@tiptap/extensions";
import { Node } from "@tiptap/react";
import { StarterKit } from "@tiptap/starter-kit";
import { libraryImageUrl } from "./doc-view";

/** The links the server keeps too: other sites, mail, and this company's own pages. */
export function allowedLink(href: string) {
  return /^https:\/\/[^\s]+$|^mailto:[^\s]+$|^\/(?![/\\])[^\s\\]*$/.test(href);
}

/** What the person typed as a link, or null when it is not one. */
export function linkOf(typed: string) {
  const value = typed.trim();
  if (allowedLink(value)) return value;
  if (/^[^\s@/]+@[^\s@/]+\.[^\s@/]+$/.test(value)) return `mailto:${value}`;
  return /^[\w-]+(\.[\w-]+)+([/?#]\S*)?$/.test(value) ? `https://${value}` : null;
}

/** An image of this document: it holds the id of the stored file, never an address. */
const LibraryImage = Node.create<{ itemId: string }>({
  name: "image",
  group: "block",
  draggable: true,
  addOptions: () => ({ itemId: "" }),
  addAttributes() {
    return {
      id: { default: null, rendered: false },
      alt: { default: null },
    };
  },
  // Pasted images of other pages and of other documents are left out.
  parseHTML() {
    return [
      {
        tag: "img[data-library-image]",
        getAttrs: (element) =>
          element.dataset.libraryItem === this.options.itemId
            ? { id: element.dataset.libraryImage, alt: element.getAttribute("alt") }
            : false,
      },
    ];
  },
  renderHTML({ node }) {
    const id = String(node.attrs.id);
    return [
      "img",
      {
        src: libraryImageUrl(this.options.itemId, id),
        alt: typeof node.attrs.alt === "string" ? node.attrs.alt : "",
        "data-library-item": this.options.itemId,
        "data-library-image": id,
      },
    ];
  },
});

/** The parts a document is made of. The server keeps the same list (40-library §9.5). */
export function docExtensions(itemId: string) {
  return [
    StarterKit.configure({
      code: false,
      codeBlock: false,
      underline: false,
      heading: { levels: [1, 2, 3] },
      dropcursor: { color: "var(--primary)", width: 2 },
      link: {
        openOnClick: false,
        defaultProtocol: "https",
        HTMLAttributes: { target: null, rel: null },
        isAllowedUri: (url) => allowedLink(url),
      },
    }),
    TaskList,
    TaskItem.configure({
      nested: true,
      a11y: { checkboxLabel: (node) => node.textContent || "チェック" },
    }),
    TableKit.configure({ table: { resizable: true, cellMinWidth: 80 } }),
    LibraryImage.configure({ itemId }),
    Placeholder.configure({
      includeChildren: true,
      placeholder: ({ node }) =>
        node.type.name === "heading"
          ? "見出し"
          : node.type.name === "paragraph"
            ? "「/」で見出しや表を入れられます"
            : "",
    }),
  ];
}
