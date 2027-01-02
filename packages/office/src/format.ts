import type { ExcelCell } from "./types";

const builtins: Record<number, string> = {
  1: "0",
  2: "0.00",
  3: "#,##0",
  4: "#,##0.00",
  5: "¥#,##0;(¥#,##0)",
  6: "¥#,##0;(¥#,##0)",
  7: "¥#,##0.00;(¥#,##0.00)",
  8: "¥#,##0.00;(¥#,##0.00)",
  9: "0%",
  10: "0.00%",
  14: "yyyy/m/d",
  15: "d-mmm-yy",
  16: "d-mmm",
  17: "mmm-yy",
  18: "h:mm AM/PM",
  19: "h:mm:ss AM/PM",
  20: "h:mm",
  21: "h:mm:ss",
  22: "yyyy/m/d h:mm",
  27: "ggge年m月d日",
  28: "ggge年m月d日",
  29: "ggge年m月d日",
  30: "m/d/yy",
  31: "yyyy年m月d日",
  32: "h時mm分",
  33: "h時mm分ss秒",
  34: "yyyy年m月",
  35: "m月d日",
  36: "ggge年m月d日",
  37: "#,##0;(#,##0)",
  38: "#,##0;(#,##0)",
  39: "#,##0.00;(#,##0.00)",
  40: "#,##0.00;(#,##0.00)",
  45: "mm:ss",
  46: "[h]:mm:ss",
  47: "mm:ss.0",
  49: "@",
  50: "ggge年m月d日",
  51: "ggge年m月d日",
  52: "yyyy年m月",
  53: "m月d日",
  54: "ggge年m月d日",
  55: "yyyy年m月",
  56: "m月d日",
  57: "ggge年m月d日",
  58: "ggge年m月d日",
};
export function builtin(id: number) {
  return builtins[id] ?? "General";
}
const eras = [
  ["令和", "R", 20190501],
  ["平成", "H", 19890108],
  ["昭和", "S", 19261225],
  ["大正", "T", 19120730],
  ["明治", "M", 18680125],
] as const;
const day = 86400000;
const origin = Date.UTC(1899, 11, 31);
const pad = (n: number, width = 2) => String(n).padStart(width, "0");
function decimal(n: number) {
  if (!n) return "0";
  const [mantissa, exponent] = Math.abs(n).toExponential(14).split("e");
  const digits = mantissa!.replace(".", "").replace(/0+$/, "");
  const position = Number(exponent) + 1;
  const value =
    position <= 0
      ? "0." + "0".repeat(-position) + digits
      : position >= digits.length
        ? digits.padEnd(position, "0")
        : digits.slice(0, position) + "." + digits.slice(position);
  return (n < 0 ? "-" : "") + value;
}
function sections(code: string) {
  if (/\[\s*[<>=]/.test(code)) return [];
  return (code.match(/(?:[^;"\\]|"[^"]*"|\\.)+|;/g) ?? []).reduce<string[]>(
    (items, token) => {
      if (token === ";") items.push("");
      else items[items.length - 1] += token;
      return items;
    },
    [""],
  );
}
function tokens(code: string) {
  return (
    code.match(/"[^"]*"|\\.|[_*].|\[[^\]]+\]|AM\/PM|y+|m+|d+|h+|s+|e+|g+|a+|[0#?,.]+|./gi) ?? []
  ).map((t) => {
    if (t.startsWith('"')) return { literal: t.slice(1, -1) };
    if (t.startsWith("\\")) return { literal: t.slice(1) };
    if (t.startsWith("[") && !/^\[h+\]$/i.test(t))
      return { literal: t.match(/^\[\$([^-\]]*)/)?.[1] ?? "" };
    if (/^[*_]/.test(t)) return { literal: "" };
    if (!/^[ymdhsega0#?,.%]|^\[h/i.test(t)) return { literal: t };
    return { token: t.toLowerCase() };
  });
}
function dateParts(code: string) {
  if (/^general$/i.test(code)) return { parts: [], date: false, time: false };
  const parts = tokens(code);
  // The E in a scientific format is not a Japanese era year.
  const pattern = tokens(code.replace(/([0#?])[eE][+-]0+/g, "$1"))
    .map((p) => p.token ?? "")
    .join("");
  const time = /h|s|am\/pm/.test(pattern);
  const date = /[ydeg]|aaa/.test(pattern) || (!time && pattern.includes("m"));
  return { parts, date, time };
}
function dateCell(n: number, code: string, base1904: boolean): ExcelCell | undefined {
  const { parts, date, time } = dateParts(code);
  if ((!date && !time) || n < 0 || n > 2958465) return;
  const seconds = Math.round(n * 86400);
  const whole = Math.floor(seconds / 86400) + (base1904 ? 1462 : 0);
  const clock = seconds % 86400;
  const dt = new Date(origin + (whole - (whole >= 60 ? 1 : 0)) * day);
  const year = dt.getUTCFullYear(),
    month = dt.getUTCMonth() + 1,
    d = whole === 60 ? 29 : dt.getUTCDate();
  const hour = Math.floor(clock / 3600),
    minute = Math.floor(clock / 60) % 60,
    second = clock % 60;
  const era = eras.find((e) => year * 10000 + month * 100 + d >= e[2]);
  const weekday = "日月火水木金土"[dt.getUTCDay()];
  const am = parts.some((p) => p.token === "am/pm");
  const shown = parts
    .map(({ token: t, literal }, i) => {
      if (!t) return literal;
      const width = t.length;
      switch (t.charAt(0)) {
        case "y":
          return width <= 2 ? pad(year % 100) : pad(year, width);
        case "d":
          return width > 2 ? weekday + (width > 3 ? "曜日" : "") : pad(d, width);
        case "a":
          return t === "am/pm" ? (hour >= 12 ? "PM" : "AM") : weekday + (width > 3 ? "曜日" : "");
        case "g":
          return era ? (width === 1 ? era[1] : width === 2 ? era[0][0] : era[0]) : "";
        case "e":
          return pad(era ? year - Math.floor(era[2] / 10000) + 1 : year, width);
        case "h":
          return pad(am ? hour % 12 || 12 : hour, width);
        case "[":
          return String(Math.floor(seconds / 3600));
        case "s":
          return pad(second, width);
        case "m": {
          const previous = parts
            .slice(0, i)
            .reverse()
            .find((p) => p.token)?.token;
          const next = parts.slice(i + 1).find((p) => p.token)?.token;
          if (previous?.includes("h") || next?.startsWith("s") || !date) return pad(minute, width);
          if (width >= 3)
            return new Date(Date.UTC(year, month - 1, 1)).toLocaleString("en-US", {
              month: width === 3 ? "short" : "long",
              timeZone: "UTC",
            });
          return pad(month, width);
        }
        default:
          return t;
      }
    })
    .join("");
  const elapsed = parts.some((p) => /^\[h+\]$/.test(p.token ?? ""));
  const value = [
    date ? year + "-" + pad(month) + "-" + pad(d) : "",
    time
      ? pad(elapsed ? Math.floor(seconds / 3600) : hour) +
        ":" +
        pad(minute) +
        (second ? ":" + pad(second) : "")
      : "",
  ]
    .filter(Boolean)
    .join(" ");
  return { value, align: "right", ...(shown !== value && { shown }) };
}
function display(n: number, code: string) {
  const parts = tokens(code);
  const pattern = parts.map((p) => p.token ?? "").join("");
  if (!pattern && !/^general$/i.test(code)) return parts.map((p) => p.literal).join("");
  if (!/^[0#.,%]+$/.test(pattern)) return;
  const match = pattern.match(/([0#,]+)(?:\.([0#]+))?/);
  if (!match) return;
  const integer = match[1]!,
    fraction = match[2] ?? "";
  const scale = integer.match(/,+$/)?.[0].length ?? 0;
  const percent = pattern.split("%").length - 1;
  const value = (Math.abs(n) * 100 ** percent) / 1000 ** scale;
  if (!Number.isFinite(value) || fraction.length > 100) return;
  const [whole, tail = ""] = value.toFixed(fraction.length).split(".");
  let digits = whole!.padStart(integer.replace(/[^0]/g, "").length, "0");
  if (digits === "0" && !integer.includes("0")) digits = "";
  if (integer.slice(0, integer.length - scale).includes(","))
    digits = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const decimals = tail.replace(/0+$/, "").padEnd(fraction.lastIndexOf("0") + 1, "0");
  const shown = digits + (decimals ? "." + decimals : "");
  return parts.map((p) => p.literal ?? p.token?.replace(/[0#,.]+/, shown)).join("");
}
export function formatNumber(n: number, code: string, base1904: boolean): ExcelCell {
  const formats = sections(code);
  const section =
    (n < 0 ? formats[1] : n === 0 ? formats[2] : undefined) ?? formats[0] ?? "General";
  const date = dateCell(n, section, base1904);
  if (date) return date;
  const percent = tokens(section).some((p) => p.token === "%");
  const value = decimal(percent && Number.isFinite(n * 100) ? n * 100 : n) + (percent ? "%" : "");
  const formatted = section === "@" ? undefined : display(n, section);
  const shown =
    formatted === undefined ? decimal(n) : (n < 0 && formats.length === 1 ? "-" : "") + formatted;
  return { value, align: "right", ...(shown !== value && { shown }) };
}
function serial(input: string, base1904: boolean, elapsed: boolean) {
  if (elapsed) {
    const duration = input.match(/^(\d{1,8}):(\d{2})(?::(\d{2}))?$/);
    if (duration) {
      const hours = Number(duration[1]),
        minutes = Number(duration[2]),
        seconds = Number(duration[3] ?? 0);
      const days = (hours * 3600 + minutes * 60 + seconds) / 86400;
      return minutes < 60 && seconds < 60 && days <= 2958465 ? days : undefined;
    }
  }
  const match = input.match(
    /^(?:(令和|平成|昭和|大正|明治|[RHSTM])?(\d{1,4}|元)[年/.-](\d{1,2})[月/.-](\d{1,2})日?)?(?:\s*(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?$/i,
  );
  if (!match || (!match[2] && !match[5])) return;
  const [, era, y, m, d, h, min, s] = match;
  const seconds = Number(h ?? 0) * 3600 + Number(min ?? 0) * 60 + Number(s ?? 0);
  if (Number(h) > 23 || Number(min) > 59 || Number(s) > 59) return;
  if (!y) return seconds / 86400;
  const start = eras.find((e) => e[0] === era || e[1] === era?.toUpperCase());
  const year = (y === "元" ? 1 : Number(y)) + (start ? Math.floor(start[2] / 10000) - 1 : 0);
  const date = new Date(Date.UTC(year, Number(m) - 1, Number(d)));
  const days =
    year === 1900 && Number(m) === 2 && Number(d) === 29
      ? 60
      : (date.getTime() - origin) / day + (date.getTime() >= Date.UTC(1900, 2, 1) ? 1 : 0);
  if (
    days !== 60 &&
    (date.getUTCFullYear() !== year ||
      date.getUTCMonth() + 1 !== Number(m) ||
      date.getUTCDate() !== Number(d))
  )
    return;
  if (start && eras.find((e) => year * 10000 + Number(m) * 100 + Number(d) >= e[2]) !== start)
    return;
  const result = days - (base1904 ? 1462 : 0) + seconds / 86400;
  return result >= 0 ? result : undefined;
}
export function numericInput(value: string, code: string, base1904: boolean) {
  const input = value.normalize("NFKC").trim();
  if (code.trim() === "@") return;
  const { date, time, parts } = dateParts(sections(code)[0] ?? "General");
  if (date || time) {
    const number = serial(
      input,
      base1904,
      parts.some((p) => /^\[h+\]$/.test(p.token ?? "")),
    );
    if (number !== undefined) return String(number);
  }
  const negative = /^\(.*\)$/.test(input) || /^[▲△]/.test(input);
  const body = input
    .replace(/^\((.*)\)$/, "$1")
    .replace(/^[▲△]/, "")
    .replace(/^[¥\\]/, "");
  if (!/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?%?$/.test(body)) return;
  if (/^\+?\d{10,15}$/.test(body) && body[0] === "+") return;
  const digits = body.replaceAll(",", "");
  if (/^[+-]?0\d/.test(digits) || digits.replace(/\D/g, "").length > 15) return;
  const number =
    (Number(digits.replace("%", "")) * (negative ? -1 : 1)) / (digits.endsWith("%") ? 100 : 1);
  return String(number);
}
