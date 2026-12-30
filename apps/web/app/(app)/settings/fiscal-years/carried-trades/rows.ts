import { detectDelimiter, parseCsvTable } from "@niho-finance/importers";
import type { CarriedTradeInput } from "@niho-finance/db";

const headers = {
  partnerName: ["取引先", "取引先名", "得意先", "仕入先", "支払先", "顧客名"],
  accountId: ["科目", "勘定科目", "科目名", "科目コード"],
  occurredOn: ["発生日", "取引日", "請求日", "計上日"],
  dueDate: ["期日", "支払期日", "入金期日", "支払日", "期限"],
  amount: ["金額", "残額", "残高", "未決済額", "未払額", "未入金額"],
  title: ["内容", "摘要", "件名", "取引内容"],
  sourceNumber: ["請求番号", "請求書番号", "元の請求番号", "伝票番号"],
  direction: ["向き", "種類", "区分"],
};
type Field = keyof typeof headers;
type Account = { id: string; name: string; code: string };
const fields = Object.keys(headers) as Field[];
const normalize = (value: string) => value.normalize("NFKC").trim();
function date(value: string) {
  const normalized = normalize(value)
    .replace(/年|月|[/.]/g, "-")
    .replace(/日$/, "");
  return normalized.replace(/^(\d{4})-(\d{1,2})-(\d{1,2})$/, (_, y: string, m: string, d: string) =>
    [y, m.padStart(2, "0"), d.padStart(2, "0")].join("-"),
  ) as CarriedTradeInput["occurredOn"];
}

export function readRows(form: FormData, accounts: Account[], bulk: boolean) {
  const get = (key: string) => {
    const value = form.get(key);
    return typeof value === "string" ? value : "";
  };
  const text = get("table");
  let table: string[][];
  try {
    table = bulk
      ? parseCsvTable(text, detectDelimiter(text), { rejectUnclosedQuote: true })
      : [fields, fields.map((key) => get(key))];
  } catch {
    throw new Error("引用符の閉じ忘れを確認してください");
  }
  const columns = table.shift()?.map(normalize) ?? [];
  const used = new Set<number>();
  const indexes = fields.map((key) => {
    const found = columns.flatMap((col, i) =>
      (bulk ? headers[key].includes(col) : col === key) ? [i] : [],
    );
    // 金額 and 残高 in one table are the invoiced and the remaining amount: never guess which.
    if (found.length > 1)
      throw new Error(
        `「${found.map((i) => columns[i]).join("」「")}」は同じ項目として読みます。1 列だけにしてください`,
      );
    found.forEach((i) => used.add(i));
    return found[0] ?? -1;
  });
  if (!table.length) throw new Error("取引を入力してください");
  const missing = fields.filter(
    (key, i) => indexes[i] === -1 && key !== "direction" && key !== "sourceNumber",
  );
  if (missing.length)
    throw new Error(
      `見出しを確認してください（${missing.map((key) => headers[key][0]).join("、")}）`,
    );
  const rows: CarriedTradeInput[] = [];
  const lines: number[] = [];
  const errors: { row: number; reason: string }[] = [];
  table.forEach((cells, i) => {
    if (cells.every((cell) => !cell.trim())) return;
    const value = (key: Field) => cells[indexes[fields.indexOf(key)] ?? -1]?.trim() ?? "";
    const source = normalize(value("accountId"));
    const candidates = accounts.filter((a) => [a.id, a.code, a.name].includes(source));
    const amount = normalize(value("amount")).replace(/円$/, "").trim();
    const kind = normalize(value("direction"));
    const direction = ["売掛", "売掛金", "入金", "未収金", "未収入金"].includes(kind)
      ? "receivable"
      : ["買掛", "買掛金", "支払", "未払金", "未払"].includes(kind)
        ? "payable"
        : undefined;
    const line = i + (bulk ? 2 : 1);
    if (kind && !direction)
      errors.push({ row: line, reason: "向きは売掛か買掛を指定してください" });
    if (cells.length !== columns.length)
      errors.push({ row: line, reason: "列の数を確認してください" });
    lines.push(line);
    rows.push({
      direction,
      accountId: candidates.length === 1 ? candidates[0]!.id : "",
      partnerName: value("partnerName"),
      occurredOn: date(value("occurredOn")),
      dueDate: date(value("dueDate")),
      amount: /^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(amount) ? BigInt(amount.replaceAll(",", "")) : 0n,
      title: value("title"),
      sourceNumber: value("sourceNumber"),
    });
  });
  if (!rows.length) throw new Error("取引を入力してください");
  return { rows, errors, lines, ignored: columns.filter((col, i) => col && !used.has(i)) };
}
