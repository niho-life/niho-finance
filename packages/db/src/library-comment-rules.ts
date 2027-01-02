export type CommentAnchor = { quote: string; before: string; after: string };

export const COMMENT_MAX = 2000;
export const QUOTE_MAX = 1000;
export const QUOTE_CONTEXT = 40;

// Selection offsets are UTF-16 indices. Count whole code points for the limits.
function splitsPair(text: string, index: number) {
  const unit = text.charCodeAt(index);
  return unit >= 0xdc00 && unit <= 0xdfff && text.codePointAt(index - 1)! > 0xffff;
}

export function quoteAt(text: string, from: number, to: number): CommentAnchor | null {
  if (from >= to || from < 0 || to > text.length) return null;
  if (splitsPair(text, from)) from--;
  if (splitsPair(text, to)) to++;
  const selection = text.slice(from, to);
  const quote = selection.trim();
  if (!quote || [...quote].length > QUOTE_MAX) return null;
  const start = from + selection.length - selection.trimStart().length;
  const end = start + quote.length;
  return {
    quote,
    before: [...text.slice(Math.max(0, start - 2 * QUOTE_CONTEXT), start)]
      .slice(-QUOTE_CONTEXT)
      .join(""),
    after: [...text.slice(end, end + 2 * QUOTE_CONTEXT)].slice(0, QUOTE_CONTEXT).join(""),
  };
}

function contextScore(text: string, from: number, to: number, anchor: CommentAnchor) {
  let score = 0;
  for (let i = 1; i <= anchor.before.length; i++) {
    const unit = anchor.before.charCodeAt(anchor.before.length - i);
    if (unit !== text.charCodeAt(from - i)) break;
    if (unit < 0xdc00 || unit > 0xdfff) score++;
  }
  for (let i = 0; i < anchor.after.length; i++) {
    const unit = anchor.after.charCodeAt(i);
    if (unit !== text.charCodeAt(to + i)) break;
    if (unit < 0xd800 || unit > 0xdbff) score++;
  }
  return score;
}

// On a frequent quote, a missing character bounds the score of every occurrence.
// Finding the bound once avoids scanning a long run of identical candidates.
function possibleContext(text: string, { before, after }: CommentAnchor) {
  let length = 0;
  for (const char of [...before].reverse()) {
    if (!text.includes(char)) break;
    length++;
  }
  for (const char of after) {
    if (!text.includes(char)) break;
    length++;
  }
  return length;
}

function betweenContexts(text: string, anchor: CommentAnchor) {
  const before = [...anchor.before].slice(-12);
  const after = [...anchor.after].slice(0, 12);
  if (before.length < 4 || after.length < 4) return null;
  const left = before.join("");
  const right = after.join("");
  let to = -1;
  for (let pos = text.indexOf(left); pos !== -1; pos = text.indexOf(left, pos + 1)) {
    const from = pos + left.length;
    // Reuse the next right boundary until the left boundary passes it.
    if (to < from) to = text.indexOf(right, from);
    if (to === -1) return null;
    if (to === from || to - from > 2 * COMMENT_MAX) continue;
    if (to - from <= COMMENT_MAX || [...text.slice(from, to)].length <= COMMENT_MAX)
      return { from, to };
  }
  return null;
}

export function locateQuote(text: string, anchor: CommentAnchor) {
  const { quote } = anchor;
  if (!quote) return null;
  let maximum = [...anchor.before, ...anchor.after].length;
  let matches = 0;
  let best = null;
  let longest = -1;
  for (let from = text.indexOf(quote); from !== -1; from = text.indexOf(quote, from + 1)) {
    const to = from + quote.length;
    const score = contextScore(text, from, to, anchor);
    if (score > longest) {
      best = { from, to };
      longest = score;
    }
    if (++matches === 128) maximum = possibleContext(text, anchor);
    if (longest === maximum) break;
  }
  return best ?? betweenContexts(text, anchor);
}
