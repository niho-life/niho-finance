/** NFKC (full-width ASCII and half-width kana fold to one form), lower-case, trimmed. */
export function normalizeText(text: string): string {
  return text.normalize("NFKC").toLowerCase().trim();
}

/** `normalizeText` without any whitespace. */
export function compactText(text: string): string {
  return normalizeText(text).replace(/\s+/gu, "");
}

/**
 * The key that tells two lines of the same kind apart from the rest (15 §4): normalized, then without
 * whitespace, digits and punctuation or symbols; letters (kana and kanji too) stay.
 * 「Vデビット GOOGLE CLOUD JAPAN 11/05」 and 「… 12/05」 share the key 「vデビットgooglecloudjapan」.
 */
export function descriptionKey(text: string): string {
  return normalizeText(text).replace(/[\s\d\p{P}\p{S}]/gu, "");
}

/** Legal-form words left out of a partner's name before it is looked for in a description. */
const LEGAL_FORM_WORDS = [
  "一般社団法人",
  "株式会社",
  "合同会社",
  "有限会社",
  "カブシキガイシャ",
  "ゴウドウガイシャ",
  "ユウゲンガイシャ",
  "(株)",
  "(同)",
  "(有)",
].map(normalizeText);

/** Bank-style abbreviations: 「カ)カクウ」「カクウ(カ」, 「ド)…」「…(ド」 (normalized: ASCII parentheses). */
const BANK_LEGAL_FORM = /^(?:カ|ド|ユ)\)|\((?:カ|ド|ユ)$/gu;

/** A partner's name without its legal form, as a description key. */
export function partnerNameKey(name: string): string {
  let text = normalizeText(name);
  for (const word of LEGAL_FORM_WORDS) text = text.replaceAll(word, "");
  return descriptionKey(text.trim().replace(BANK_LEGAL_FORM, ""));
}
