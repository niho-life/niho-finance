import { csvText, encodeCsv } from "../csv";

export interface FilingRow {
  field: string;
  label: string;
  value: string | bigint | null;
  source: string;
}

export interface FilingSection {
  id: string;
  title: string;
  edition: string;
  url?: string | null;
  rows: FilingRow[];
}

export function filingRow(
  field: string,
  label: string,
  value: FilingRow["value"],
  source: string,
): FilingRow {
  return { field, label, value, source };
}

export function filingCsv(sections: readonly FilingSection[]): Uint8Array {
  return encodeCsv(
    csvText([
      ["様式", "版", "欄", "項目", "値", "根拠", "状態"],
      ...sections.flatMap((section) =>
        section.rows.map((row) => [
          section.title,
          section.edition,
          row.field,
          row.label,
          row.value ?? "",
          row.source,
          row.value === null ? "入力待ち" : "",
        ]),
      ),
    ]),
    "utf8",
  );
}
