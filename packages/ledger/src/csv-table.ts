const QUOTE = '"';
const CR = "\r";
const LF = "\n";

/** A row is blank when every cell is empty after trimming (an empty line, or only commas). */
export function isBlankRow(row: readonly string[]): boolean {
  return row.every((cell) => cell.trim() === "");
}

/**
 * Splits CSV text into rows of cells (RFC 4180): double quotes, `""` inside quotes, line breaks
 * inside quotes, and CRLF / LF / CR record ends. Trailing empty lines are dropped. Cells are
 * returned as written (not trimmed); a quote that does not open a cell is kept as a character.
 */
export function parseCsvTable(
  text: string,
  delimiter: Delimiter = ",",
  options: { rejectUnclosedQuote?: boolean } = {},
): string[][] {
  const source = text.startsWith("\uFEFF") ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let cellStarted = false;

  const endCell = (): void => {
    row.push(cell);
    cell = "";
    cellStarted = false;
  };
  const endRow = (): void => {
    endCell();
    rows.push(row);
    row = [];
  };

  for (let index = 0; index < source.length; index += 1) {
    const char = source.charAt(index);
    if (quoted) {
      if (char === QUOTE) {
        if (source.charAt(index + 1) === QUOTE) {
          cell += QUOTE;
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        cell += char;
      }
      continue;
    }
    if (char === delimiter) {
      endCell();
      continue;
    }
    switch (char) {
      case QUOTE:
        if (cellStarted) cell += char;
        else quoted = true;
        cellStarted = true;
        break;
      case CR:
        if (source.charAt(index + 1) === LF) index += 1;
        endRow();
        break;
      case LF:
        endRow();
        break;
      default:
        cell += char;
        cellStarted = true;
    }
  }
  if (quoted && options.rejectUnclosedQuote) throw new Error("Unclosed CSV quote");
  if (cellStarted || cell !== "" || row.length > 0) endRow();

  while (rows.length > 0 && rows[rows.length - 1]?.every((value) => value === "")) rows.pop();
  return rows;
}

type Delimiter = "," | "\t" | ";";

/** The delimiter that splits the most of the first 20 lines, ignoring quoted text and blank lines. */
export function detectDelimiter(text: string): Delimiter {
  const delimiters: readonly Delimiter[] = [",", "\t", ";"];
  const scores = delimiters.map((delimiter) => ({ delimiter, lines: 0, total: 0, inLine: 0 }));
  let quoted = false;
  let nonempty = false;
  let rows = 0;
  for (let index = 0; index <= text.length && rows < 20; index++) {
    const char = text.charAt(index);
    if (char === QUOTE) quoted = !quoted;
    if (quoted && char !== "") continue;
    if (char === CR || char === LF || char === "") {
      if (nonempty) rows++;
      for (const score of scores) {
        if (nonempty && score.inLine > 0) {
          score.lines++;
          score.total += score.inLine;
        }
        score.inLine = 0;
      }
      nonempty = false;
    } else {
      if (char.trim()) nonempty = true;
      const score = scores.find(({ delimiter }) => delimiter === char);
      if (score) score.inLine++;
    }
  }
  // The comma wins a tie: a mark inside a 摘要 must not split a file that reads with commas.
  return scores.reduce((best, score) =>
    score.lines > best.lines || (score.lines === best.lines && score.total > best.total)
      ? score
      : best,
  ).delimiter;
}
