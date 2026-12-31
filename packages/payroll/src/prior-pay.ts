import { attendanceHeaders, columnKey, headerRow, matchColumns } from "./attendance-mapping";

export function priorLabel(row: { fromMonth: string | null; payMonth: string; kind: string }) {
  const end = Number(row.payMonth.slice(5));
  return row.fromMonth
    ? `導入前 ${Number(row.fromMonth.slice(5))}〜${end} 月の合計`
    : `導入前 ${end} 月の${row.kind === "bonus" ? "賞与" : "給与"}`;
}

export const priorPayAliases = {
  employee: [
    "従業員",
    "氏名",
    "社員名",
    "従業員名",
    "スタッフ名",
    "社員氏名",
    "従業員氏名",
    "名前",
  ],
  kind: ["種類", "支給区分", "給与区分", "給与・賞与"],
  paymentDate: ["支給日", "支払日", "給与支給日", "給与支払日", "振込日"],
  payMonth: ["支給月", "支払月", "支給年月", "支払年月"],
  fromMonth: ["開始月", "合計開始月"],
  taxablePay: [
    "課税支給額",
    "課税支給合計",
    "課税支給額合計",
    "課税対象額",
    "課税合計",
    "課税支給計",
    "賞与額",
    "賞与支給額",
  ],
  nonTaxablePay: [
    "非課税支給額",
    "非課税支給合計",
    "非課税支給額合計",
    "非課税合計",
    "非課税支給計",
    "非課税通勤費",
  ],
  socialInsurance: [
    "健保・介護・厚年",
    "社会保険料",
    "社会保険料合計",
    "社会保険合計",
    "社会保険料計",
  ],
  employmentInsurance: ["雇用保険料", "雇用保険", "雇用保険料本人負担"],
  withheld: ["源泉所得税", "所得税", "源泉徴収税額", "源泉税", "所得税額"],
  residentTax: ["住民税", "住民税額", "市町村民税"],
  taxColumn: ["税額表", "税区分", "甲乙区分", "甲乙", "所得税区分"],
  dependents: ["扶養親族等の数", "扶養人数", "扶養親族数", "扶養数", "扶養親族等数"],
  employmentWages: ["雇用保険対象賃金", "雇用保険対象額", "雇保対象額"],
  healthSmr: ["健康保険標準報酬月額", "健保標準報酬月額"],
  pensionSmr: ["厚生年金標準報酬月額", "厚年標準報酬月額"],
  fixedPay: ["固定的賃金", "固定給"],
  basisDays: ["支払基礎日数", "基礎日数"],
  workDays: ["労働日数", "出勤日数", "勤務日数"],
  workMinutes: ["労働時間", "総労働時間", "勤務時間"],
  overtime: ["時間外", "時間外労働時間", "残業時間"],
  holiday: ["休日", "休日労働時間", "休日出勤時間"],
  night: ["深夜", "深夜労働時間", "深夜時間"],
  startsOn: ["計算期間開始日", "期間開始日"],
  endsOn: ["計算期間終了日", "期間終了日"],
  memo: ["メモ", "備考"],
};
export type PriorField = keyof typeof priorPayAliases;
export const priorFields = Object.keys(priorPayAliases) as PriorField[];
export type PriorCells = Partial<Record<PriorField, string>>;
export type PriorMapping = {
  fields: Record<PriorField, string[]>;
  ignored: string[];
  timeFormat: null;
  /** Whether the total of 社会保険料 has 雇用保険料 in it; asked when the file does not say. */
  socialTotalIncludesEmployment?: boolean | undefined;
};

const SOCIAL_PARTS = [
  "健康保険料",
  "介護保険料",
  "厚生年金保険料",
  "厚生年金",
  "健康保険",
  "介護保険",
  "子ども・子育て支援金",
];

/** The column of 社会保険料 that may have 雇用保険料 in it, which the file has on its own too. */
export function ambiguousSocialTotal({ fields }: PriorMapping): string | null {
  if (!fields.employmentInsurance.length) return null;
  const known = new Set(["健保・介護・厚年", ...SOCIAL_PARTS].map(columnKey));
  return fields.socialInsurance.find((name) => !known.has(columnKey(name))) ?? null;
}

export function priorColumns(table: string[][]) {
  const index = headerRow(
    table,
    new Set([...Object.values(priorPayAliases).flat(), ...SOCIAL_PARTS, "姓", "名"].map(columnKey)),
  );
  const headers = attendanceHeaders(table[index] ?? []);
  const mapping: PriorMapping = {
    fields: matchColumns(headers, priorPayAliases),
    ignored: [],
    timeFormat: null,
  };
  if (!mapping.fields.employee.length && headers.includes("姓") && headers.includes("名"))
    mapping.fields.employee = ["姓", "名"];
  // A total often includes 雇用保険料, which has its own item: the parts are added up when given.
  const separate = headers.filter((name) => SOCIAL_PARTS.includes(name));
  const has = (word: string) => separate.some((name) => name.startsWith(word));
  if (!mapping.fields.socialInsurance.length || (has("健康保険") && has("厚生年金")))
    mapping.fields.socialInsurance = separate;
  return { index, headers, mapping };
}
