/** Keeps a spreadsheet from reading a text that someone typed as a formula. */
export const safe = <T extends string | null | undefined>(value: T) =>
  value && /^[\s\uFEFF]*[=+@-]/u.test(value) ? "'" + value : value;
