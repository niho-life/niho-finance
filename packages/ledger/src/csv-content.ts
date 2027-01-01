export const CSV_ENCODINGS = ["utf8", "sjis"] as const;
export type CsvEncoding = (typeof CSV_ENCODINGS)[number];
export const CSV_CONTENT_TYPES: Readonly<Record<CsvEncoding, string>> = {
  utf8: "text/csv; charset=utf-8",
  sjis: "text/csv; charset=Shift_JIS",
};
