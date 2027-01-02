import { libraryExportName, libraryFormat, type LibraryExportItem } from "@niho-finance/db";
import type { LibraryDoc, LibraryDocNode, LibrarySheet } from "@niho-finance/db/library-body";
import { CSV_CONTENT_TYPES, toCsv } from "@niho-finance/ledger";
import {
  createExcel,
  createMarkdown,
  createWord,
  imageSize,
  type DocImage,
} from "@niho-finance/office";
import { zipSync } from "fflate";

export type LibraryExportTools = {
  /** Only the screen's server makes a PDF: the API has neither its fonts nor the room for it. */
  pdf: (
    input: { title: string } & (
      { doc: LibraryDoc; images: ReadonlyMap<string, DocImage> } | { sheet: LibrarySheet }
    ),
  ) => Promise<Uint8Array>;
  /** For a picture that older Word and a PDF cannot show. */
  png: (bytes: Uint8Array) => Promise<Uint8Array>;
};

/** A link inside the app leads nowhere from a file: it gets the address of the app, or is left out. */
function withAddress(node: LibraryDocNode, app: string | undefined): LibraryDocNode {
  const { marks, content } = node;
  return {
    ...node,
    ...(marks && {
      marks: marks.flatMap((mark) => {
        if (mark.type !== "link" || !mark.attrs.href.startsWith("/")) return [mark];
        return app
          ? [{ type: "link" as const, attrs: { href: new URL(mark.attrs.href, app).href } }]
          : [];
      }),
    }),
    ...(content && { content: content.map((child) => withAddress(child, app)) }),
  };
}

/** One resource as a file; `null` when its kind has no such format. */
export async function exportLibrary(
  item: LibraryExportItem,
  format: string,
  read: (storageKey: string) => Promise<Uint8Array>,
  { pdf, png }: Partial<LibraryExportTools> = {},
): Promise<{ name: string; mime: string; bytes: Uint8Array } | null> {
  const title = item.name;
  const file = (extension: string, bytes: Uint8Array, mime?: string) => ({
    name: libraryExportName(`${title}.${extension}`),
    mime: mime ?? libraryFormat(`file.${extension}`)!.mime,
    bytes,
  });
  const utf8 = (text: string) => new TextEncoder().encode(text);
  if (item.kind === "file")
    return format
      ? null
      : { name: libraryExportName(title), mime: item.mime, bytes: await read(item.storageKey) };
  if (item.kind === "link")
    return format === "url"
      ? file("url", utf8(`[InternetShortcut]\r\nURL=${item.url}\r\n`), "text/plain")
      : null;
  if (item.kind === "sheet") {
    const sheet = item.body;
    if (format === "xlsx") return file(format, createExcel({ title, sheet }));
    if (format === "pdf" && pdf) return file(format, await pdf({ title, sheet }));
    if (format !== "csv") return null;
    const rows = sheet.rows.map((row) => sheet.columns.map((c) => row.cells[c.id] ?? ""));
    return file(
      format,
      utf8(toCsv([sheet.columns.map((c) => c.name), ...rows])),
      CSV_CONTENT_TYPES.utf8,
    );
  }
  if (item.kind !== "doc") return null;
  const app = process.env.NIHO_FINANCE_APP_URL?.trim();
  const doc: LibraryDoc = {
    type: "doc",
    content: item.body.content.map((node) => withAddress(node, app)),
  };
  if (format === "md") {
    const names = new Map<string, string>();
    const files: Record<string, Uint8Array> = {};
    for (const { id, mime, storageKey } of item.images) {
      const name = `${id}.${mime.slice("image/".length)}`;
      names.set(id, name);
      files[`images/${name}`] = await read(storageKey);
    }
    const text = file(format, utf8(createMarkdown(doc, names)));
    return names.size
      ? file("zip", zipSync({ ...files, [text.name]: text.bytes }, { level: 0 }))
      : text;
  }
  if (format !== "docx" && !(format === "pdf" && pdf)) return null;
  const images = new Map<string, DocImage>();
  for (const { id, mime, storageKey } of item.images) {
    const bytes = await read(storageKey);
    const size = imageSize(bytes);
    // Its text stands in for a picture that cannot be read.
    if (!size) continue;
    images.set(
      id,
      mime === "image/webp" && png
        ? { bytes: await png(bytes), mime: "image/png", ...size }
        : { bytes, mime, ...size },
    );
  }
  return file(
    format,
    format === "docx" ? createWord({ title, doc, images }) : await pdf!({ title, doc, images }),
  );
}
