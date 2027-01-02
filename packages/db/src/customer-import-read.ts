// Requires features: customers
import { parseStatementDate } from "@niho-finance/importers";
import { isBlankRow } from "@niho-finance/ledger";
import { safe } from "./csv-safe";
import {
  customerContactSchema,
  customerSchema,
  customerMemoLimit,
  customerRecordLimit,
  isPhoneLike,
  normalizeCustomerText,
} from "./customer-schemas";
import { SettingsError } from "./errors";

export const importFields = {
  顧客: [
    "会社名",
    "顧客名",
    "顧客名のふりがな",
    "区分",
    "電話",
    "携帯",
    "メール",
    "住所",
    "きっかけ",
    "メモ",
    "担当",
  ],
  連絡先: [
    "氏名",
    "氏名のふりがな",
    "部署・役職",
    "連絡先の電話",
    "連絡先の携帯",
    "連絡先のメール",
  ],
  対応: ["対応した日", "対応の内容"],
} as const;
export type ImportField = (typeof importFields)[keyof typeof importFields][number];
export type Mapping = (ImportField | "")[];
export type ImportInput = {
  table: string[][];
  mapping?: Mapping;
  assigneeId?: string;
  source?: string;
  fileName?: string | null;
};
type Handler = { id: string; name: string | null; email: string };
/** The words of a heading, by field. A word after `=` is read only as the whole heading. */
const aliases: Record<ImportField, string> = {
  会社名: "企業名 法人名 社名 屋号 店名 組織名 =会社 =company =companyname",
  氏名: "お名前 担当者 担当者名 代表者 代表者名 姓名 フルネーム 連絡先名 =姓 =名 =name =fullname =firstname =lastname",
  顧客名: "お客様名 お客様 取引先 取引先名 得意先 得意先名 名前 =顧客 =名称",
  顧客名のふりがな: "",
  氏名のふりがな: "=セイ =メイ",
  区分: "法人個人 種別",
  電話: "電話番号 代表電話 固定電話 phone phonenumber =tel =連絡先",
  携帯: "携帯電話 携帯番号 mobile mobilephone",
  メール: "メールアドレス e-mail email mail mailaddress",
  住所: "所在地 郵便番号 〒 都道府県 市区町村 市町村 町名番地 番地 建物名 建物 =address",
  きっかけ: "流入経路 問い合わせ元 紹介元 媒体",
  メモ: "備考 特記事項 コメント note memo",
  担当: "自社担当 営業担当 当社担当 自社担当者 営業担当者 当社担当者",
  "部署・役職": "部署 役職 部署名 役職名 肩書 続柄 連絡先の役割",
  連絡先の電話: "",
  連絡先の携帯: "",
  連絡先のメール: "",
  対応した日: "対応日 対応日時 連絡日 訪問日 商談日 問い合わせ日 =日時 =日付",
  対応の内容: "対応内容 対応履歴 問い合わせ内容 相談内容 経緯 =内容",
};
const joinable = new Set(["顧客名", "住所", "メモ", "部署・役職", "氏名", "氏名のふりがな"]);
const companyType =
  /株式会社|有限会社|合同会社|合資会社|合名会社|一般社団法人|一般財団法人|公益社団法人|公益財団法人|特定非営利活動法人|npo法人|医療法人|社会福祉法人|学校法人|宗教法人|協同組合|\([株有同医社]\)/gu;
export function customerNameKey(name: string) {
  const key = normalizeCustomerText(name);
  return key.replace(companyType, "") || key;
}
function kind(value: string) {
  const key = normalizeCustomerText(value);
  if (["会社", "法人", "企業", "company"].includes(key)) return "company";
  if (["個人", "個人客", "person"].includes(key)) return "person";
  return null;
}
function headingKey(text: string) {
  return normalizeCustomerText(text).replace(/\((?:必須|任意)\)|[^\p{L}\p{N}〒]/gu, "");
}
const wholeHeadings = new Map<string, ImportField>();
const headingEnds: { field: ImportField; key: string }[] = [];
for (const [name, words] of Object.entries(aliases)) {
  const field = name as ImportField;
  for (const word of [name, ...words.split(" ")].filter(Boolean)) {
    const key = headingKey(word);
    wholeHeadings.set(key, field);
    // 「営業担当者」のように、担当は頭に付く語で自社か相手かが変わる。
    if (!word.startsWith("=") && field !== "担当") headingEnds.push({ field, key });
  }
}
headingEnds.sort((a, b) => b.key.length - a.key.length);
function matchKey(text: string): ImportField | "" {
  const key = text.replace(/\d+$/u, "");
  const whole = wholeHeadings.get(key) ?? wholeHeadings.get(key.replace(/様$/u, ""));
  if (whole) return whole;
  const base = key.replace(/(?:フリガナ|ヨミガナ|カナ|ヨミ|読ミ)$/u, "");
  if (base !== key) {
    const field = base && matchKey(base);
    if (field === "会社名" || field === "顧客名") return "顧客名のふりがな";
    return !base || field === "氏名" || field === "氏名のふりがな" ? "氏名のふりがな" : "";
  }
  const field = headingEnds.find((word) => key.endsWith(word.key))?.field ?? "";
  if (/^(?:ゴ?担当者|先方)/u.test(key))
    if (field === "電話" || field === "携帯" || field === "メール") return `連絡先の${field}`;
  return field;
}
function matchHeading(text: string) {
  return matchKey(headingKey(text)) || matchKey(headingKey(text.replace(/[(（[［].*$/u, "")));
}
function unescapeCell(value: string) {
  const rest = value.slice(1);
  return (
    value.startsWith("'") && (safe(rest) !== rest || /^[\t\r]/u.test(rest)) ? rest : value
  ).trim();
}
function dateOf(value: string, now: Date) {
  const match = /^(.+?)(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/u.exec(value.normalize("NFKC"));
  if (!match) return null;
  const day = parseStatementDate(match[1]!.replace(/\([日月火水木金土]\)$/u, ""));
  if (!day) return null;
  const time = [match[2], match[3], match[4]].map((v) => (v ?? "00").padStart(2, "0")).join(":");
  const date = new Date(day + "T" + time + "+09:00");
  return date <= now && !time.startsWith("24:") ? date : null;
}
function chunks(value: string, limit: number) {
  const parts: string[] = [];
  for (let i = 0; i < value.length;) {
    let end = Math.min(i + limit, value.length);
    if (end < value.length && /[\uD800-\uDBFF]/u.test(value[end - 1]!)) end--;
    parts.push(value.slice(i, end));
    i = end;
  }
  return parts;
}
export function readCustomerImport(input: ImportInput, handlers: Handler[], now = new Date()) {
  const { table, mapping } = input;
  const users = new Map<string, Handler>();
  for (const handler of handlers) {
    for (const key of [handler.name, handler.email])
      if (key && !users.has(normalizeCustomerText(key)))
        users.set(normalizeCustomerText(key), handler);
  }
  // 表の担当は名字だけのことが多い。同じ名字が 2 人いれば読まない。
  const surnames = handlers.map((h) =>
    normalizeCustomerText(/^\S+(?=\s)/u.exec(h.name ?? "")?.[0] ?? ""),
  );
  for (const [i, surname] of surnames.entries())
    if (surname && surnames.indexOf(surname) === surnames.lastIndexOf(surname))
      if (!users.has(surname)) users.set(surname, handlers[i]!);
  let header = -1,
    best = 0;
  for (const [i, row] of table.slice(0, 10).entries()) {
    const score = row.filter(matchHeading).length;
    if (score > best) {
      header = i;
      best = score;
    }
  }
  const data = table.slice(header + 1);
  if (data.length > 5000) throw new SettingsError("表は 5,000 行までです");
  const width = Math.max(0, ...table.slice(Math.max(0, header)).map((row) => row.length));
  const guesses = Array.from({ length: width }, (_, i) => matchHeading(table[header]?.[i] ?? ""));
  const named = guesses.filter((field) => field === "会社名" || field === "顧客名").length;
  const hasPerson = named > 1 || guesses.includes("氏名");
  const used = new Set<string>();
  const columns = guesses.map((guess, i) => {
    const title = (table[header]?.[i] ?? "").trim();
    const examples: string[] = [];
    let kinds = 0,
      staff = 0,
      filled = 0;
    for (const row of data) {
      const value = row[i]?.trim();
      if (!value) continue;
      filled++;
      if (examples.length < 2) examples.push(value);
      if (kind(value)) kinds++;
      if (users.has(normalizeCustomerText(value))) staff++;
    }
    let field: string = mapping?.[i] ?? guess;
    if (!mapping) {
      const key = headingKey(title);
      if (field === "区分" && !kinds) field = "";
      if (key === "担当" && !staff && !hasPerson) field = "氏名";
      // 「担当者」は相手の担当のことも自社の担当のこともある。値が利用者の名前なら自社の担当。
      if (/^担当者名?$/u.test(key) && staff * 2 > filled) field = "担当";
      if (key === "名前" && named > 1) field = "氏名";
      if (field && used.has(field) && (field === "顧客名" || !joinable.has(field))) field = "メモ";
    }
    if (!Object.hasOwn(aliases, field) || (used.has(field) && !joinable.has(field))) field = "";
    used.add(field);
    return { title: title || `${i + 1} 列目`, examples, field: field as Mapping[number] };
  });
  const hasName = ["会社名", "氏名", "顧客名"].some((key) => used.has(key));
  const explicitContact = ["連絡先の電話", "連絡先の携帯", "連絡先のメール"].some((key) =>
    used.has(key),
  );
  const order = columns.map((c) => c.field);
  const memos = columns.filter((c) => c.field === "メモ");
  const plainMemo = memos.length === 1 && matchHeading(memos[0]!.title) === "メモ";
  const rows = data.flatMap((raw, index) => {
    if (isBlankRow(raw)) return [];
    const values: Partial<Record<ImportField, string>> = {};
    for (const [i, { field, title }] of columns.entries()) {
      const value = unescapeCell(raw[i] ?? "");
      if (!field || !value) continue;
      const part =
        field === "住所" && /^〒?\d{3}-?\d{4}$/u.test(value.normalize("NFKC"))
          ? "〒" + value.replace(/^〒/u, "") + " "
          : field === "メモ" && !plainMemo
            ? title + ": " + value
            : value;
      const separator = field === "住所" ? "" : field === "メモ" ? "\n" : " ";
      values[field] = values[field] ? values[field] + separator + part : part;
    }
    const notices: string[] = [];
    const notes: { field: ImportField; text: string }[] = [];
    if (values.メモ) notes.push({ field: "メモ", text: values.メモ });
    const name = values.会社名 ?? values.顧客名 ?? values.氏名 ?? "";
    const person =
      (values.会社名 || values.顧客名 ? values.氏名 : undefined) ??
      (values.会社名 ? values.顧客名 : undefined);
    const type: "company" | "person" = values.会社名
      ? "company"
      : !values.顧客名
        ? "person"
        : (kind(values.区分 ?? "") ??
          (normalizeCustomerText(name).match(companyType) || person ? "company" : "person"));
    const reason = !name
      ? "顧客の名前がありません"
      : !customerSchema.shape.name.safeParse(name).success
        ? "顧客の名前が長すぎます"
        : null;
    function note(label: ImportField, value: string) {
      notes.push({ field: label, text: label + ": " + value });
      notices.push(label + "「" + value + "」はメモに入れます");
    }
    function read(
      field: ImportField,
      schema: { safeParse: (v: string) => { success: boolean; data?: string | null } },
      value = values[field],
    ) {
      if (!value) return null;
      let text = value;
      if (field.endsWith("電話") || field.endsWith("携帯")) {
        const digits = normalizeCustomerText(value, true);
        if (isPhoneLike(value) && !value.includes("+") && /^(?:\d{9}|[789]0\d{8})$/u.test(digits)) {
          text = "0" + value;
          notices.push(field + "の先頭の 0 を補いました");
        }
      }
      const result = schema.safeParse(text);
      if (!result.success) note(field, value);
      return result.data ?? null;
    }
    const handler = values.担当 && users.get(normalizeCustomerText(values.担当));
    if (values.担当 && !handler) {
      notes.push({ field: "担当", text: "担当: " + values.担当 });
      notices.push("担当「" + values.担当 + "」は利用者にいません");
    }
    if (values.区分 && !kind(values.区分)) note("区分", values.区分);
    if (values.会社名 && values.氏名 && values.顧客名 && values.顧客名 !== values.会社名)
      note("顧客名", values.顧客名);
    const contactName = person && read("氏名", customerContactSchema.shape.name, person);
    const personal = !!person && !explicitContact;
    const fields = customerSchema.shape;
    const mobile = read("携帯", fields.mobile);
    const email = read("メール", fields.email);
    const kana = read("氏名のふりがな", fields.nameKana);
    const detail = {
      role: read("部署・役職", customerContactSchema.shape.role),
      phone: read("連絡先の電話", fields.phone),
      mobile: read("連絡先の携帯", fields.mobile),
      email: read("連絡先のメール", fields.email),
    };
    const contact = contactName
      ? {
          name: contactName,
          nameKana: kana,
          ...detail,
          mobile: personal ? mobile : detail.mobile,
          email: personal ? email : detail.email,
        }
      : null;
    const own = {
      phone: read("電話", fields.phone),
      mobile: personal && contact ? null : mobile,
      email: personal && contact ? null : email,
    };
    if (!contact) {
      for (const [key, label] of [
        ["phone", "連絡先の電話"],
        ["mobile", "連絡先の携帯"],
        ["email", "連絡先のメール"],
      ] as const)
        if (!own[key]) own[key] = detail[key];
        else if (detail[key] && detail[key] !== own[key]) note(label, detail[key]);
      if (detail.role) note("部署・役職", detail.role);
      if (person && kana) note("氏名のふりがな", kana);
    }
    const customer = {
      kind: type,
      name,
      nameKana: read("顧客名のふりがな", fields.nameKana) ?? (!person ? kana : null),
      ...own,
      address: read("住所", fields.address),
      source: read("きっかけ", fields.source, values.きっかけ ?? input.source),
      assigneeId: handler ? handler.id : input.assigneeId || null,
    };
    notes.sort((a, b) => order.indexOf(a.field) - order.indexOf(b.field));
    const [memo, ...overflow] = chunks(notes.map((n) => n.text).join("\n"), customerMemoLimit);
    if (overflow.length) notices.push("メモの続きは対応の記録に入れます");
    const date = values.対応した日;
    const occurredAt = date ? dateOf(date, now) : null;
    if (date && !occurredAt) notices.push("日付「" + date + "」を読めません");
    const content =
      date && !occurredAt
        ? [date, values.対応の内容].filter(Boolean).join("\n")
        : (values.対応の内容 ?? (date ? "対応" : ""));
    const records = chunks(content, customerRecordLimit).map((text) => ({
      content: text,
      occurredAt,
    }));
    if (records.length > 1) notices.push("対応の内容を分けて記録します");
    records.push(
      ...chunks(overflow.join(""), customerRecordLimit).map((content) => ({
        content,
        occurredAt: null,
      })),
    );
    return [
      {
        number: header + index + 2,
        customer: { ...customer, memo: memo ?? null },
        contact,
        records,
        notices,
        reason,
      },
    ];
  });
  return { columns, hasName, rows };
}
export type ImportRow = ReturnType<typeof readCustomerImport>["rows"][number];
