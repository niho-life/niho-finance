import type { WordNumbering } from "./types";

const kana =
  "アイウエオカキクケコサシスセソタチツテトナニヌネノハヒフヘホマミムメモヤユヨラリルレロワヰヱヲン";
const iroha =
  "イロハニホヘトチリヌルヲワカヨタレソツネナラムウヰノオクヤマケフコエテアサキユメミシヱヒモセス";
function letters(n: number, alphabet: string) {
  if (n < 1) return String(n);
  let result = "";
  while (n > 0) {
    n--;
    result = alphabet[n % alphabet.length] + result;
    n = Math.floor(n / alphabet.length);
  }
  return result;
}
function kanji(n: number, legal: boolean) {
  const digits = legal ? "零壱弐参四五六七八九" : "〇一二三四五六七八九";
  const units = legal ? ["", "拾", "百", "千"] : ["", "十", "百", "千"];
  if (n === 0) return digits[0]!;
  if (n < 0 || !Number.isSafeInteger(n)) return String(n);
  let result = "";
  for (let group = 0; n; group++) {
    let part = "";
    for (let i = 0; i < 4; i++) {
      const digit = n % 10;
      if (digit) part = (digit === 1 && i && !legal ? "" : digits[digit]!) + units[i]! + part;
      n = Math.floor(n / 10);
    }
    if (part) result = part + ["", "万", "億", "兆"][group]! + result;
  }
  return result;
}
function roman(n: number) {
  if (n < 1 || n > 3999) return String(n);
  let result = "";
  for (const [value, symbol] of [
    [1000, "M"],
    [900, "CM"],
    [500, "D"],
    [400, "CD"],
    [100, "C"],
    [90, "XC"],
    [50, "L"],
    [40, "XL"],
    [10, "X"],
    [9, "IX"],
    [5, "V"],
    [4, "IV"],
    [1, "I"],
  ] as const) {
    result += symbol.repeat(Math.floor(n / value));
    n %= value;
  }
  return result;
}
function format(n: number, style: string) {
  switch (style) {
    case "none":
      return "";
    case "decimalZero":
      return String(n).padStart(2, "0");
    case "decimalFullWidth":
    case "decimalFullWidth2":
      return String(n).replace(/\d/g, (c) => String.fromCharCode(0xff10 + Number(c)));
    case "decimalEnclosedCircle":
      return n === 0
        ? "⓪"
        : n >= 1 && n <= 20
          ? String.fromCharCode(0x245f + n)
          : n >= 21 && n <= 35
            ? String.fromCharCode(0x3250 + n - 20)
            : n >= 36 && n <= 50
              ? String.fromCharCode(0x32b0 + n - 35)
              : String(n);
    case "decimalEnclosedParen":
      return n >= 1 && n <= 20 ? String.fromCharCode(0x2473 + n) : "(" + n + ")";
    case "japaneseLegal":
      return kanji(n, true);
    case "japaneseCounting":
    case "japaneseDigitalTenThousand":
    case "chineseCounting":
    case "chineseCountingThousand":
    case "ideographTraditional":
    case "taiwaneseCounting":
    case "taiwaneseCountingThousand":
      return kanji(n, false);
    case "ideographDigital":
      return String(n).replace(/\d/g, (d) => "〇一二三四五六七八九"[Number(d)]!);
    case "aiueo":
    case "aiueoFullWidth":
    case "iroha":
    case "irohaFullWidth": {
      const label = letters(n, style.startsWith("aiueo") ? kana : iroha);
      if (style.endsWith("FullWidth")) return label;
      const half = "ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓﾔﾕﾖﾗﾘﾙﾚﾛﾜヰヱｦﾝ";
      return [...label].map((c) => half[kana.indexOf(c)] ?? c).join("");
    }
    case "upperLetter":
      return letters(n, "ABCDEFGHIJKLMNOPQRSTUVWXYZ");
    case "lowerLetter":
      return letters(n, "abcdefghijklmnopqrstuvwxyz");
    case "upperRoman":
      return roman(n);
    case "lowerRoman":
      return roman(n).toLowerCase();
    default:
      return String(n);
  }
}
export function numberLabels(
  list: ({ id: string; level: number } | null)[],
  numbering: WordNumbering,
): string[] {
  const groups = new Map<string, number[]>();
  const used = new Set<string>();
  return list.map((item) => {
    if (!item || !Object.hasOwn(numbering, item.id)) return "";
    const { group, levels } = numbering[item.id]!;
    const level = levels[item.level];
    if (!level) return "";
    const counters = groups.get(group) ?? [];
    groups.set(group, counters);
    counters.length = item.level + 1;
    const key = item.id + ":" + item.level;
    if (counters[item.level] === undefined || (level.restart && !used.has(key)))
      counters[item.level] = level.start;
    else counters[item.level]!++;
    used.add(key);
    if (level.format === "none") return "";
    return level.text
      .replace(/%([1-9])/g, (_, digit: string) => {
        const i = Number(digit) - 1;
        return format(
          counters[i] ?? levels[i]?.start ?? 1,
          level.legal ? "decimal" : (levels[i]?.format ?? "decimal"),
        );
      })
      .replace(/[\uE000-\uF8FF]/g, "・");
  });
}
