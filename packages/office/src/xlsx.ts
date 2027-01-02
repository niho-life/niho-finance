import { reference, writeCell } from "./excel";
import { numericInput, formatNumber } from "./format";
import { officePackage } from "./package";
import { escape, X, R } from "./xml";

type Sheet = {
  columns: { id: string; name: string; type: string; width: number }[];
  rows: { cells: Record<string, string> }[];
};

/** As on the screen: commas, and the digits after the point that were written. */
function amountFormat(value: string) {
  const digits = value.split(".")[1]?.length ?? 0;
  return digits ? "#,##0." + "0".repeat(Math.min(15, digits)) : "#,##0";
}

export function createExcel({ title, sheet }: { title: string; sheet: Sheet }): Uint8Array {
  const book = officePackage("xl/workbook.xml", "spreadsheetml.sheet");
  const name =
    title
      .replace(/[\p{Cc}\p{Cs}:*?/\\[\]]/gu, "_")
      .trim()
      .slice(0, 31)
      .replace(/^[ ']+|[ \uD800-\uDBFF']+$/g, "") || "Sheet1";
  const date = "yyyy-mm-dd";
  // Each is a style below, after the ones of a text and a heading.
  const formats = new Set<string>();
  const styleOf = (code: string) => String([...formats.add(code)].indexOf(code) + 2);
  const rows = [
    sheet.columns.map((c) => c.name),
    ...sheet.rows.map((row) => sheet.columns.map((c) => row.cells[c.id] ?? "")),
  ];
  const data = rows
    .map((values, r) => {
      const cells = values
        .map((value, c) => {
          const type = sheet.columns[c]!.type;
          const code = type === "date" ? date : "General";
          const valid =
            r > 0 &&
            (type === "number"
              ? /^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)
              : type === "date" && /^\d{4}-\d\d-\d\d$/.test(value) && value !== "1900-02-29");
          const number = valid ? numericInput(value, code, false) : undefined;
          const numeric =
            number !== undefined &&
            (type === "number" || formatNumber(Number(number), code, false).value === value);
          return writeCell(
            undefined,
            reference(r, c),
            r === 0
              ? "1"
              : numeric
                ? styleOf(type === "date" ? date : amountFormat(value))
                : undefined,
            r > 0 && type === "check" && value === "1" ? "✓" : value,
            numeric ? code : "@",
            false,
            "",
          );
        })
        .join("");
      return `<row r="${r + 1}">${cells}</row>`;
    })
    .join("");
  const widths = sheet.columns
    .map(
      (c, i) => `<col min="${i + 1}" max="${i + 1}" width="${(c.width - 5) / 7}" customWidth="1"/>`,
    )
    .join("");
  const rel = book.link("worksheet", "worksheets/sheet1.xml");
  book.part(
    "xl/worksheets/sheet1.xml",
    "spreadsheetml.worksheet",
    `<worksheet xmlns="${X}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView></sheetViews><cols>${widths}</cols><sheetData>${data}</sheetData></worksheet>`,
  );
  book.link("styles", "styles.xml");
  book.part(
    "xl/styles.xml",
    "spreadsheetml.styles",
    `<styleSheet xmlns="${X}"><numFmts count="${formats.size}">${[...formats].map((code, i) => `<numFmt numFmtId="${164 + i}" formatCode="${code}"/>`).join("")}</numFmts><fonts count="2"><font><sz val="11"/><name val="Yu Gothic"/></font><font><b/><sz val="11"/><name val="Yu Gothic"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${formats.size + 2}"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>${[...formats].map((_, i) => `<xf numFmtId="${164 + i}" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>`).join("")}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
  );
  return book.finish(
    `<workbook xmlns="${X}" xmlns:r="${R}"><bookViews><workbookView/></bookViews><sheets><sheet name="${escape(name)}" sheetId="1" r:id="${rel}"/></sheets></workbook>`,
  );
}
