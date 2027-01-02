import { zipSync, strToU8, unzipSync } from "fflate";
import { R, W, X } from "../src/xml";

export function zip(entries: Record<string, string>) {
  return zipSync(
    Object.fromEntries(Object.entries(entries).map(([name, xml]) => [name, strToU8(xml)])),
  );
}
export function get(bytes: Uint8Array, name: string) {
  return new TextDecoder().decode(unzipSync(bytes)[name]);
}
function rels(links: Record<string, string>) {
  return (
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    Object.entries(links)
      .map(
        ([type, target], index) =>
          '<Relationship Id="r' +
          index +
          '" Type="' +
          R +
          "/" +
          type.split("_")[0] +
          '" Target="' +
          target +
          '"/>',
      )
      .join("") +
    "</Relationships>"
  );
}
const wordRoot = '<a:document xmlns:a="' + W + '" xmlns:r="' + R + '"><a:body>';
const num = '<a:pPr><a:pStyle a:val="clause"/></a:pPr>';
const row = (first: string, second: string) =>
  "<a:tr><a:trPr><a:cantSplit/></a:trPr><a:tc><a:tcPr><a:vMerge " +
  first +
  "/></a:tcPr><a:p><a:r><a:t>共通</a:t></a:r></a:p></a:tc><a:tc><a:p><a:r><a:t>" +
  second +
  "</a:t></a:r></a:p></a:tc></a:tr>";
export const paragraph =
  "<a:p>" +
  num +
  '<a:bookmarkStart a:id="9" a:name="mark"/><a:commentRangeStart a:id="1"/><a:r><a:t>甲</a:t></a:r><a:r><a:rPr><a:u a:val="single"/><a:sz a:val="24"/></a:rPr><a:t xml:space="preserve">    </a:t></a:r><a:r><a:rPr><a:b a:val="0"/></a:rPr><a:t>乙</a:t></a:r><a:commentRangeEnd a:id="1"/><a:bookmarkEnd a:id="9"/><a:r><a:commentReference a:id="1"/></a:r></a:p>';
export const wordPath = "word/main.xml";
export function word(body?: string) {
  const xml =
    body ??
    [
      '<a:sdt><a:sdtPr><a:docPartObj><a:docPartGallery a:val="Table of Contents"/></a:docPartObj></a:sdtPr><a:sdtContent><a:p><a:r><a:t>目次</a:t></a:r></a:p></a:sdtContent></a:sdt>',
      paragraph,
      '<a:p><a:r><a:t>前</a:t><a:drawing><pic:pic xmlns:pic="urn:pic"/></a:drawing><a:footnoteReference a:id="1"/><a:t>後</a:t></a:r><a:fldSimple a:instr="DATE"><a:r><a:t>今日</a:t></a:r></a:fldSimple><a:del><a:r><a:delText>旧</a:delText></a:r></a:del><a:ins><a:r><a:t>新</a:t></a:r></a:ins></a:p>',
      '<a:tbl><a:tblGrid><a:gridCol a:w="900"/><a:gridCol a:w="1200"/></a:tblGrid>' +
        row('a:val="restart"', "一") +
        row("", "二") +
        "</a:tbl>",
      '<a:p><a:pPr><a:sectPr><a:pgSz a:w="800"/></a:sectPr></a:pPr><a:r><a:t>末尾</a:t></a:r></a:p>',
      '<a:sectPr><a:headerReference r:id="r3"/></a:sectPr>',
    ].join("");
  return zip({
    "_rels/.rels": rels({ officeDocument: "word/main.xml" }),
    [wordPath]: wordRoot + xml + "</a:body></a:document>",
    "word/_rels/main.xml.rels": rels({
      styles: "styles.xml",
      numbering: "nums.xml",
      footnotes: "foot.xml",
      header: "header.xml",
    }),
    "word/styles.xml":
      '<a:styles xmlns:a="' +
      W +
      '"><a:style a:styleId="base"><a:pPr><a:outlineLvl a:val="1"/><a:numPr><a:numId a:val="1"/></a:numPr></a:pPr><a:rPr><a:b/></a:rPr></a:style><a:style a:styleId="clause"><a:basedOn a:val="base"/></a:style></a:styles>',
    "word/nums.xml":
      '<a:numbering xmlns:a="' +
      W +
      '"><a:abstractNum a:abstractNumId="1">' +
      ["第%1条", "(%2)", "%3"]
        .map(
          (text, i) =>
            '<a:lvl a:ilvl="' +
            i +
            '"><a:numFmt a:val="' +
            (i === 2 ? "decimalEnclosedCircle" : "decimal") +
            '"/><a:lvlText a:val="' +
            text +
            '"/></a:lvl>',
        )
        .join("") +
      '</a:abstractNum><a:num a:numId="1"><a:abstractNumId a:val="1"/></a:num></a:numbering>',
    "word/foot.xml":
      '<a:footnotes xmlns:a="' +
      W +
      '"><a:footnote a:id="1"><a:p><a:r><a:t>注釈</a:t></a:r></a:p></a:footnote></a:footnotes>',
    "word/header.xml": '<a:hdr xmlns:a="' + W + '"><a:p><a:r><a:t>契約書</a:t></a:r></a:p></a:hdr>',
    "word/media/a.png": "image",
  });
}
const x = '<worksheet xmlns="' + X + '" xmlns:r="' + R + '">';
export const sheetPath = "xl/data/a.xml";
export function excel() {
  const sheet =
    x +
    '<dimension ref="A1:H4"/><cols><col min="1" max="1" width="12" style="1"/><col min="3" max="3" hidden="1"/></cols><sheetData>' +
    '<row r="1"><c r="A1" s="1"><v>1234</v></c><c r="B1" s="2"><v>0.08</v></c><c r="C1" s="3"><v>46392</v></c><c r="D1" s="4"><v>46392</v></c><c r="E1" s="1"><v>-500</v></c><c r="F1" t="s"><v>0</v></c><c r="G1"><f t="shared" si="0">A1</f><v>1234</v></c><c r="H1"><f t="shared" si="0"/><v>1234</v></c></row>' +
    '<row r="2" s="3"><c r="B2" t="b"><v>1</v></c><c r="C2"><f t="array" ref="C2:D2">A1</f><v>1</v></c></row>' +
    '<row r="5"><c r="A5" s="1"/></row></sheetData><mergeCells><mergeCell ref="A3:B3"/></mergeCells><tableParts><tablePart r:id="r0"/></tableParts><pivotTableParts><pivotTablePart r:id="r1"/></pivotTableParts></worksheet>';
  return zip({
    "_rels/.rels": rels({ officeDocument: "xl/book.xml" }),
    "xl/book.xml":
      '<workbook xmlns="' +
      X +
      '" xmlns:r="' +
      R +
      '"><sheets><sheet sheetId="8" name="表" r:id="r0"/><sheet sheetId="9" name="保護" r:id="r1"/><sheet sheetId="10" state="veryHidden" name="裏" r:id="r2"/></sheets><extLst/></workbook>',
    "xl/_rels/book.xml.rels": rels({
      worksheet: "data/a.xml",
      worksheet_2: "b.xml",
      worksheet_3: "c.xml",
      styles: "styles.xml",
      sharedStrings: "strings.xml",
    }),
    "xl/data/_rels/a.xml.rels": rels({
      table: "../table.xml",
      pivotTableDefinition: "../pivot.xml",
    }),
    "xl/table.xml": '<table xmlns="' + X + '" ref="A4:B6" totalsRowCount="1"/>',
    "xl/pivot.xml":
      '<pivotTableDefinition xmlns="' + X + '"><location ref="E4:F5"/></pivotTableDefinition>',
    [sheetPath]: sheet,
    "xl/b.xml": x + "<sheetData/><sheetProtection/></worksheet>",
    "xl/c.xml": x + "<sheetData/></worksheet>",
    "xl/strings.xml":
      '<sst xmlns="' +
      X +
      '"><si><r><t>共</t></r><r><t>有</t></r><rPh><t>きょうゆう</t></rPh></si></sst>',
    "xl/styles.xml":
      '<styleSheet xmlns="' +
      X +
      '"><numFmts><numFmt numFmtId="170" formatCode="[$¥-411]#,##0;[赤](¥#,##0)"/></numFmts><cellXfs>' +
      [0, 170, 9, 14, 27].map((id) => '<xf numFmtId="' + id + '"/>').join("") +
      "</cellXfs></styleSheet>",
  });
}
