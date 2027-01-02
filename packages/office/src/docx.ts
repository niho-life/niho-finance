import { clean } from "./errors";
import { officePackage } from "./package";
import { marks, markTypes } from "./styles";
import { tableCells } from "./table";
import { escape, R, W } from "./xml";

export type DocNode = {
  type: string;
  attrs?: Record<string, string | number | boolean | number[] | null>;
  content?: DocNode[];
  text?: string;
  marks?: ({ type: "bold" | "italic" | "strike" } | { type: "link"; attrs: { href: string } })[];
};
export type DocImage = { bytes: Uint8Array; mime: string; width: number; height: number };
const text = (s: string) => escape(clean(s));
const fonts = '<w:rFonts w:ascii="Yu Gothic" w:hAnsi="Yu Gothic" w:eastAsia="游ゴシック"/>';
const style = (name: string, level?: number) =>
  `<w:style w:type="paragraph" w:styleId="${name.replace(" ", "")}"${name === "Normal" ? ' w:default="1"' : ""}><w:name w:val="${name}"/>${level ? `<w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="80"/><w:outlineLvl w:val="${level - 1}"/></w:pPr><w:rPr><w:b/><w:sz w:val="${36 - level * 4}"/></w:rPr>` : name === "Quote" ? '<w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="480"/></w:pPr>' : ""}</w:style>`;

export function createWord({
  title,
  doc,
  images,
}: {
  title: string;
  doc: { content: DocNode[] };
  images: ReadonlyMap<string, DocImage>;
}): Uint8Array {
  const book = officePackage("word/document.xml", "wordprocessingml.document");
  const definitions: string[] = [],
    instances: string[] = [];
  const media = new Map<string, string>();
  let drawing = 0;
  function image(node: DocNode) {
    const id = String(node.attrs?.id),
      data = images.get(id);
    const alt = text(String(node.attrs?.alt ?? ""));
    if (!data) return `<w:r><w:t>${alt}</w:t></w:r>`;
    let rel = media.get(id);
    if (!rel) {
      const ext = data.mime === "image/jpeg" ? "jpg" : data.mime === "image/webp" ? "webp" : "png";
      const path = "media/" + (media.size + 1) + "." + ext;
      book.files.set("word/" + path, data.bytes);
      rel = book.link("image", path);
      media.set(id, rel);
    }
    const scale = Math.min(9525, (9360 * 635) / data.width, (13200 * 635) / data.height);
    const size = `cx="${Math.max(1, Math.round(data.width * scale))}" cy="${Math.max(1, Math.round(data.height * scale))}"`;
    return `<w:r><w:drawing><wp:inline><wp:extent ${size}/><wp:docPr id="${++drawing}" name="Image ${drawing}" descr="${alt}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="Image"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${rel}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext ${size}/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
  }
  function inline(node: DocNode) {
    if (node.type === "hardBreak") return "<w:r><w:br/></w:r>";
    if (node.type === "image") return image(node);
    const link = node.marks?.find((m) => m.type === "link");
    // Word takes them only in this order.
    const props = markTypes
      .filter((type) => node.marks?.some((m) => m.type === type))
      .map((type) => `<w:${marks[type]}/>`)
      .concat(link ? '<w:color w:val="0563C1"/><w:u w:val="single"/>' : []);
    const run = `<w:r><w:rPr>${props.join("")}</w:rPr><w:t xml:space="preserve">${text(node.text ?? "")}</w:t></w:r>`;
    return link
      ? `<w:hyperlink r:id="${book.link("hyperlink", link.attrs.href, true)}">${run}</w:hyperlink>`
      : run;
  }
  function table(node: DocNode): string {
    const lines = node.content ?? [];
    const { widths, sized, rows } = tableCells(lines);
    const body = rows
      .map((cells, y) => {
        const header = lines[y]!.content?.every((c) => c.type === "tableHeader");
        const columns = cells.map(({ node: cell, span, line, down }) => {
          const merge = line ? "<w:vMerge/>" : down > 1 ? '<w:vMerge w:val="restart"/>' : "";
          const fill =
            cell.type === "tableHeader"
              ? '<w:shd w:val="clear" w:color="auto" w:fill="EAEAEA"/>'
              : "";
          const content = line ? "" : blocks(cell.content ?? []);
          // A cell ends with a paragraph.
          return `<w:tc><w:tcPr><w:gridSpan w:val="${span}"/>${merge}${fill}</w:tcPr>${content}${content.endsWith("</w:p>") ? "" : "<w:p/>"}</w:tc>`;
        });
        return `<w:tr>${header ? "<w:trPr><w:tblHeader/></w:trPr>" : ""}${columns.join("")}</w:tr>`;
      })
      .join("");
    const full = 9360 / widths.reduce((a, b) => a + b, 0);
    const scale = sized ? Math.min(15, full) : full;
    const grid = widths
      .map((w) => `<w:gridCol w:w="${Math.max(15, Math.round(w * scale))}"/>`)
      .join("");
    const borders = ["top", "left", "bottom", "right", "insideH", "insideV"]
      .map((side) => `<w:${side} w:val="single" w:sz="4" w:color="BBBBBB"/>`)
      .join("");
    return `<w:tbl><w:tblPr><w:tblBorders>${borders}</w:tblBorders><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>${grid}</w:tblGrid>${body}</w:tbl>`;
  }
  function blocks(nodes: DocNode[], depth = 0, quote = false, marker = ""): string {
    return nodes
      .map((node) => {
        const children = node.content ?? [];
        if (node.type === "table") return table(node);
        if (node.type === "blockquote") return blocks(children, depth, true);
        if (["orderedList", "bulletList", "taskList"].includes(node.type)) {
          const level = Math.min(8, depth);
          const id = definitions.length + 1;
          const ordered = node.type === "orderedList";
          if (node.type !== "taskList") {
            const levels = Array.from(
              { length: level + 1 },
              (_, i) =>
                `<w:lvl w:ilvl="${i}"><w:start w:val="${Number(node.attrs?.start ?? 1)}"/><w:numFmt w:val="${ordered ? "decimal" : "bullet"}"/><w:lvlText w:val="${ordered ? "%" + (i + 1) + "." : "•"}"/><w:pPr><w:ind w:left="${(i + 1) * 480}" w:hanging="240"/></w:pPr></w:lvl>`,
            ).join("");
            definitions.push(
              `<w:abstractNum w:abstractNumId="${id}"><w:multiLevelType w:val="multilevel"/>${levels}</w:abstractNum>`,
            );
            instances.push(`<w:num w:numId="${id}"><w:abstractNumId w:val="${id}"/></w:num>`);
          }
          return children
            .map((item) =>
              blocks(
                item.content ?? [],
                depth + 1,
                quote,
                node.type === "taskList"
                  ? `<w:r><w:t xml:space="preserve">${item.attrs?.checked ? "☑" : "☐"} </w:t></w:r>`
                  : `<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${id}"/></w:numPr>`,
              ),
            )
            .join("");
        }
        const name =
          node.type === "heading"
            ? "Heading" + Number(node.attrs?.level ?? 1)
            : quote
              ? "Quote"
              : "Normal";
        const number = marker.startsWith("<w:numPr") ? marker : "";
        const border =
          node.type === "horizontalRule"
            ? '<w:pBdr><w:bottom w:val="single" w:sz="6"/></w:pBdr>'
            : "";
        const content = node.type === "image" ? image(node) : children.map(inline).join("");
        const p = `<w:p><w:pPr><w:pStyle w:val="${name}"/>${number}${border}${depth && !number ? `<w:ind w:left="${Math.min(9, depth) * 480}"/>` : ""}</w:pPr>${number ? "" : marker}${content}</w:p>`;
        marker = "";
        return p;
      })
      .join("");
  }
  // Word makes one table of two that touch.
  const body = blocks(doc.content).replaceAll("</w:tbl><w:tbl>", "</w:tbl><w:p/><w:tbl>");
  book.link("styles", "styles.xml");
  book.part(
    "word/styles.xml",
    "wordprocessingml.styles",
    `<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr>${fonts}<w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults>${style("Normal")}${[1, 2, 3].map((i) => style("Heading " + i, i)).join("")}${style("Quote")}</w:styles>`,
  );
  if (definitions.length) {
    book.link("numbering", "numbering.xml");
    book.part(
      "word/numbering.xml",
      "wordprocessingml.numbering",
      `<w:numbering xmlns:w="${W}">${definitions.join("")}${instances.join("")}</w:numbering>`,
    );
  }
  book.title(clean(title));
  return book.finish(
    `<w:document xmlns:w="${W}" xmlns:r="${R}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1273" w:bottom="1440" w:left="1273" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`,
  );
}
