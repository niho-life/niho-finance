export type OfficeKind = "word" | "excel" | "csv" | "text";
export type OfficeNote = { label: "変更履歴" | "コメント"; count: number };
export type WordMark = { type: "bold" | "italic" | "underline" | "strike" };
export type WordNode = {
  type: string;
  attrs?: Record<string, unknown>;
  content?: WordNode[];
  text?: string;
  marks?: WordMark[];
};
export type WordDoc = { type: "doc"; content: WordNode[] };
export type WordNumbering = Record<string, { group: string; levels: WordLevel[] }>;
export type WordLevel = {
  start: number;
  restart: boolean;
  format: string;
  text: string;
  legal: boolean;
};
export type ExcelCell = {
  value: string;
  shown?: string;
  align?: "right" | "center";
  formula?: true;
  locked?: true;
};
export type ExcelSheet = {
  id: string;
  name: string;
  locked: boolean;
  widths: number[];
  rows: number;
  rowsWithCells: Record<number, Record<number, ExcelCell>>;
};
export type OfficeBody =
  | { kind: "word"; doc: WordDoc; numbering: WordNumbering; notes: OfficeNote[] }
  | { kind: "excel"; sheets: ExcelSheet[]; formulas: boolean; recalculates: boolean }
  | { kind: "csv"; rows: string[][]; encoding: "UTF-8" | "Shift_JIS" }
  | { kind: "text"; text: string; encoding: "UTF-8" | "Shift_JIS" };
export type OfficeEdit =
  | { kind: "word"; doc: WordDoc }
  | { kind: "excel"; cells: { sheet: string; row: number; column: number; value: string }[] }
  | {
      kind: "csv";
      columns: (number | null)[];
      rows: { from: number | null; cells: string[] | null }[];
    }
  | { kind: "text"; text: string };
