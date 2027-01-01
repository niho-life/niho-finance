import {
  ATTENDANCE_COLUMNS,
  attendanceDays,
  attendanceMinutes,
  attendanceNumber,
  type AttendanceInput,
  type TimeFormat,
} from "./attendance";

export const attendanceFields = {
  employee: "従業員",
  workedMinutes: "総労働時間",
  attendedDays: "出勤日数",
  absentDays: "欠勤日数",
  paidLeaveDays: "有休日数",
  paidLeaveMinutes: "有休時間",
  latenessMinutes: "遅刻早退",
  withinMinutes: "法定内残業",
  overtimeMinutes: "法定外残業",
  over60Minutes: "60 時間超",
  holidayMinutes: "法定休日",
  nightMinutes: "深夜",
  scheduledDays: "所定労働日数",
  averageWorkMinutes: "月平均所定労働時間",
} satisfies Record<
  | Exclude<keyof AttendanceInput, "workedDays" | "scheduledOvertimeMinutes" | "workedLeaveMinutes">
  | "employee",
  string
>;
export type Field = keyof typeof attendanceFields;
export const fields = Object.keys(attendanceFields) as Field[];
export const requiredFields: Field[] = ["employee", "attendedDays"];
export const timeFields = fields.filter((key) => key.endsWith("Minutes"));

export interface AttendanceMapping {
  fields: Record<Field, string[]>;
  ignored: string[];
  timeFormat: TimeFormat | null;
}

export const columnKey = (text: string) => text.normalize("NFKC").replace(/\s/g, "");
export function attendanceHeaders(row: string[]) {
  const counts = new Map<string, number>();
  const taken = new Set(row.map(columnKey));
  return row.map((raw) => {
    const key = columnKey(raw);
    let count = (counts.get(key) ?? 0) + 1;
    if (count === 1 && key) {
      counts.set(key, count);
      return key;
    }
    let name = `${key || "見出しなし"}（${count} つ目）`;
    while (taken.has(name)) name = `${key || "見出しなし"}（${++count} つ目）`;
    counts.set(key, count);
    taken.add(name);
    return name;
  });
}

const dictionary: Record<Field, string[]> = {
  employee: [
    "従業員",
    "氏名",
    "名前",
    "従業員名",
    "社員名",
    "スタッフ名",
    "従業員氏名",
    "社員氏名",
  ],
  workedMinutes: [
    "労働（分）",
    "総労働時間",
    "総勤務時間",
    "総実労働時間",
    "実労働時間",
    "実働時間",
    "労働時間合計",
  ],
  attendedDays: ["出勤日数", "労働日数", "実働日数", "総出勤日数"],
  absentDays: ["欠勤日数"],
  paidLeaveDays: [
    "有休日数",
    "有給日数",
    "有給休暇日数",
    "年次有給休暇日数",
    "有休取得日数",
    "有給取得日数",
  ],
  paidLeaveMinutes: ["有休（分）", "有休時間", "有給時間", "時間有休", "時間有給", "時間単位有休"],
  latenessMinutes: ["遅刻早退（分）", "遅刻早退", "遅刻早退時間", "遅刻早退（時間）"],
  withinMinutes: ["法定内（分）", "法定内残業", "法定内残業時間", "法定内時間外労働時間"],
  overtimeMinutes: [
    "時間外（分）",
    "法定外残業",
    "法定外残業時間",
    "法定時間外労働時間",
    "法定外時間外労働時間",
    "時間外（時間）",
  ],
  over60Minutes: ["60時間超", "60時間超残業時間", "60時間超（時間）", "時間外60時間超"],
  holidayMinutes: ["法定休日（分）", "法定休日（時間）", "法定休日労働時間", "法定休日勤務時間"],
  nightMinutes: ["深夜（分）", "深夜（時間）", "深夜労働時間", "深夜勤務時間"],
  scheduledDays: ["所定労働日数", "所定日数"],
  averageWorkMinutes: ["月平均所定労働（時間）", "月平均所定労働時間"],
};
const numbers = ["従業員番号", "社員番号", "従業員コード", "社員コード", "スタッフコード"];
const splitLate = ["遅刻時間", "早退時間"];
const known = new Set(
  [
    ...Object.values(dictionary).flat(),
    ...numbers,
    ...splitLate,
    "姓",
    "名",
    ...ATTENDANCE_COLUMNS,
  ].map(columnKey),
);

/** Columns of these fields change the pay: one with data is never left out without asking. */
const paidColumns = new Set(
  [
    ...(
      [
        "absentDays",
        "paidLeaveDays",
        "paidLeaveMinutes",
        "latenessMinutes",
        "withinMinutes",
        "overtimeMinutes",
        "over60Minutes",
        "holidayMinutes",
        "nightMinutes",
      ] satisfies Field[]
    ).flatMap((key) => dictionary[key]),
    ...splitLate,
  ].map(columnKey),
);

export function headerRow(table: string[][], headings: ReadonlySet<string> = known) {
  let best = 0;
  let most = -1;
  table.slice(0, 5).forEach((row, i) => {
    const score = row.filter((name) => headings.has(columnKey(name))).length;
    if (score > most) {
      best = i;
      most = score;
    }
  });
  return best;
}

export function matchColumns<K extends string>(headers: string[], aliases: Record<K, string[]>) {
  return Object.fromEntries(
    Object.entries<string[]>(aliases).map(([key, names]) => [
      key,
      names
        .map(columnKey)
        .filter((name) => headers.includes(name))
        .slice(0, 1),
    ]),
  ) as Record<K, string[]>;
}

export function suggestMapping(headers: string[]): AttendanceMapping {
  const pick = (names: string[]) =>
    names
      .map(columnKey)
      .filter((name) => headers.includes(name))
      .slice(0, 1);
  const selected = matchColumns(headers, dictionary);
  if (!selected.employee.length)
    selected.employee =
      headers.includes("姓") && headers.includes("名") ? ["姓", "名"] : pick(numbers);
  if (!selected.latenessMinutes.length)
    selected.latenessMinutes = splitLate.filter((name) => headers.includes(name));
  return { fields: selected, ignored: [], timeFormat: null };
}

export function templateMapping(headers: string[]): AttendanceMapping | null {
  const names = ATTENDANCE_COLUMNS.map(columnKey);
  if (!names.every((name) => headers.includes(name))) return null;
  const selected = suggestMapping([]);
  const order: Field[] = [
    "employee",
    "scheduledDays",
    "attendedDays",
    "absentDays",
    "latenessMinutes",
    "overtimeMinutes",
    "holidayMinutes",
    "nightMinutes",
    "over60Minutes",
    "averageWorkMinutes",
  ];
  order.forEach((key, i) => {
    selected.fields[key] = [names[i]!];
  });
  return { ...selected, timeFormat: "decimal" };
}

/** The columns with data that must be used or left out on purpose. */
export function decisionHeaders(headers: string[], rows: string[][]): string[] {
  return headers.filter(
    (name, i) =>
      (paidColumns.has(name) ||
        (!known.has(name) && /残業|時間外|休日|深夜|早出|超過/.test(name))) &&
      rows.some((row) => {
        const value = attendanceNumber(row[i] ?? "");
        return /[1-9]/.test(value);
      }),
  );
}

export function needsTimeFormat(value: string) {
  const number = attendanceNumber(value);
  return /^\d+(?:\.\d+)?$/.test(number) && /[1-9]/.test(number);
}

/** What is left to decide before the rows can be read; the screen and the server share it. */
export function openItems(
  mapping: AttendanceMapping,
  headers: readonly string[],
  decisions: readonly string[],
  numeric: ReadonlySet<string>,
) {
  const used = Object.values(mapping.fields).flat();
  return {
    required: requiredFields.filter((key) => !mapping.fields[key].length),
    missing: fields.filter((key) => mapping.fields[key].some((name) => !headers.includes(name))),
    ambiguous: decisions.filter((name) => !used.includes(name) && !mapping.ignored.includes(name)),
    timeFormat:
      mapping.timeFormat === null &&
      timeFields.some((key) => mapping.fields[key].some((name) => numeric.has(name))),
  };
}

export function sameMapping(a: AttendanceMapping | undefined, b: AttendanceMapping) {
  const parts = ({ fields: chosen, ignored, timeFormat }: AttendanceMapping) =>
    JSON.stringify([fields.map((key) => chosen[key]), [...ignored].sort(), timeFormat]);
  return a !== undefined && parts(a) === parts(b);
}

export function doubleCountWarnings(
  mapping: AttendanceMapping,
  headers: string[],
  rows: string[][],
) {
  const warnings = new Set<string>();
  for (const key of fields) {
    const names = mapping.fields[key];
    if (key === "employee" || names.length < 2) continue;
    const values = names.map((name) => {
      const index = headers.indexOf(name);
      return rows.map((row) =>
        timeFields.includes(key)
          ? attendanceMinutes(row[index] ?? "", mapping.timeFormat ?? "decimal")
          : attendanceDays(row[index] ?? ""),
      );
    });
    const totals = rows.map((_, i) => values.reduce((sum, column) => sum + (column[i] ?? 0), 0));
    const valid = values.every((column) => column.every((value) => value !== null));
    for (const [i, name] of names.entries()) {
      const matches =
        valid &&
        totals.some((total) => total > 0) &&
        totals.every((total, r) => total === 2 * values[i]![r]!);
      for (const [j, other] of names.entries()) {
        if (i === j) continue;
        const suffix = other.slice(name.length);
        const nested = other.startsWith(name) && /^\([^()]+\)$/.test(columnKey(suffix));
        if (nested || (matches && (names.length > 2 || i < j)))
          warnings.add(
            `「${name}」に「${other}」が含まれている可能性があります。二重に数えていないか確かめてください`,
          );
      }
    }
  }
  return [...warnings];
}
