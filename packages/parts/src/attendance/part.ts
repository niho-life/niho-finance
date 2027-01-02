import { z } from "zod";
import {
  addDays,
  daysBetween,
  monthsAfterInclusive,
  isCalendarDate,
  type CalendarDate,
} from "@niho-finance/ledger";
import {
  ATTENDANCE_TABLES,
  attendanceDayTypes,
  attendanceLeaves,
  attendanceProblems,
  calculateAttendance,
  calculateAttendanceMonth,
  calculateWage,
  fiveDayPeriods,
  isPublicHoliday,
  isScheduledDay,
  isYearMonth,
  leaveBalance,
  leaveExpiry,
  overtimeLimits,
  paidDays,
  PayrollTableMissingError,
  proposeLeave,
  weekBeginning,
  type AttendanceMonthDay,
} from "@niho-finance/payroll/attendance";
import { date, defineOperation, InputError, yen, type Part } from "../operation";

const holidays = {
  id: "japan-public-holidays-2022",
  title: "国民の祝日",
  from: "2022-01-01",
  to: "2099-12-31",
};
const premiumBasis = ({
  id,
  title,
  effectiveFrom,
  effectiveTo,
}: (typeof ATTENDANCE_TABLES)[number]) => ({
  id,
  title,
  from: effectiveFrom,
  to: effectiveTo,
});

const weekday = z.int().min(0).max(6);
const scheduled = z.int().min(1).max(1440);
const minutes = z.int().min(0);
const yearMonth = z
  .string()
  .refine(isYearMonth, { error: "月は YYYY-MM で指定してください" })
  .transform((value) => value);
const dayCount = z
  .string()
  .regex(/^\d{1,3}(\.[05])?$/, "日数は 0〜999.5 日の半日単位の文字で指定してください（例 20.5）")
  .transform(Number);
const amount = z.int().min(0).pipe(yen);

const calendar = defineOperation({
  name: "calendar",
  title: "1 年の暦",
  input: z.strictObject({
    start: date.describe("暦の初日（YYYY-MM-DD）。12 か月分が 2022 年から 2099 年に収まる日を指定"),
    weekdays: z
      .array(weekday.describe("曜日の番号。日曜が 0、土曜が 6"))
      .max(7)
      .describe("所定労働日の曜日（0 は日曜、1 は月曜、…、6 は土曜）。重複不可"),
    legalHoliday: weekday.describe("法定休日の曜日（0 は日曜、…、6 は土曜）"),
    publicHolidaysOff: z.boolean().describe("祝日を休日にする場合は true"),
    companyHolidays: z
      .array(date.describe("会社の休日（YYYY-MM-DD）"))
      .default([])
      .describe("会社で決めた休日の日付の一覧。省略時は空"),
    scheduledMinutes: scheduled.describe("1 日の所定労働時間（分）"),
  }),
  run(input) {
    const { start, weekdays, legalHoliday, companyHolidays, scheduledMinutes } = input;
    if (new Set(weekdays).size !== weekdays.length)
      throw new InputError("同じ曜日は 1 回だけ指定してください", "weekdays");
    if (
      start < holidays.from ||
      start > holidays.to ||
      monthsAfterInclusive(start, 12) > holidays.to
    )
      throw new InputError(
        "12 か月分が 2022-01-01 から 2099-12-31 に収まる初日を指定してください",
        "start",
        "UNSUPPORTED_PERIOD",
      );
    const end = monthsAfterInclusive(start, 12);
    const days = [];
    let scheduledDays = 0;
    for (let day = start; day <= end; day = addDays(day, 1)) {
      const type =
        new Date(day).getUTCDay() === legalHoliday
          ? "legal_holiday"
          : isScheduledDay(day, input, companyHolidays)
            ? "workday"
            : "day_off";
      if (type === "workday") scheduledDays++;
      days.push({ date: day, type, publicHoliday: isPublicHoliday(day) });
    }
    return {
      result: {
        days,
        scheduledDays,
        averageWorkMinutes: Math.trunc((scheduledDays * scheduledMinutes) / 12),
      },
      basis: [holidays],
    };
  },
});

const clock = z
  .string()
  .regex(
    /^(?:(?:[0-3]\d|4[0-7]):[0-5]\d|48:00)$/,
    "時刻は 00:00〜48:00 の HH:MM で指定してください",
  );
const workDay = z
  .strictObject({
    date: date.describe("勤務日（YYYY-MM-DD）。日をまたぐ勤務は出勤した日"),
    type: z
      .enum(attendanceDayTypes)
      .describe("暦の区分。workday は労働日、day_off は休日、legal_holiday は法定休日"),
    start: clock.optional().describe("出勤時刻（日本時間、HH:MM）。勤務が無ければ省略"),
    end: clock
      .optional()
      .describe("退勤時刻（日本時間、HH:MM）。翌日 1 時半は 25:30。未打刻なら省略"),
    breaks: z
      .array(
        z
          .strictObject({
            start: clock.describe("休憩開始（日本時間、HH:MM）。翌日は 24:00 以降"),
            end: clock.optional().describe("休憩終了（日本時間、HH:MM）。未打刻なら省略"),
          })
          .describe("1 回の休憩"),
      )
      .default([])
      .describe("休憩を開始順に並べる。省略時は空"),
    leave: z
      .enum(attendanceLeaves)
      .optional()
      .describe(
        "休みの区分。paid_leave は有給、half_paid_leave は半日有給、special_leave は特別休暇、compensatory_leave は代休、absence は欠勤",
      ),
    specialLeavePaid: z
      .boolean()
      .optional()
      .describe("特別休暇のときだけ指定。無給なら false、省略時は有給"),
    leaveMinutes: z
      .int()
      .min(1)
      .optional()
      .describe("時間単位の有給休暇（分）。leave を使わず指定"),
    scheduledMinutes: minutes
      .optional()
      .describe("この日だけの所定労働時間（分）。省略時は期間共通の所定時間"),
    employed: z
      .boolean()
      .default(true)
      .describe("在籍中なら true。入社前・退職後は false。省略時は true"),
    onLeave: z.boolean().default(false).describe("産休・育休などで休業中なら true。省略時は false"),
  })
  .describe("暦の区分と打刻、休暇の 1 日分");

function timestamp(day: CalendarDate, time?: string) {
  if (!time) return null;
  const midnight = Date.parse(day + "T00:00:00+09:00");
  const offset = Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
  return new Date(midnight + offset * 60000).toISOString();
}

function messages(lines: string[]) {
  return [...new Set(lines)].sort().map((line) => {
    const match = /^(\d{4}-\d{2}-\d{2}) (.*)$/.exec(line);
    return match
      ? { date: match[1], message: match[2]!.replace(/^の週/, "この日からの週") }
      : { message: line };
  });
}

const month = defineOperation({
  name: "month",
  title: "月の集計",
  input: z.strictObject({
    period: z
      .strictObject({
        start: date.describe("集計の初日（YYYY-MM-DD）"),
        end: date.describe("集計の最終日（YYYY-MM-DD）。初日を含めて 61 日以内"),
      })
      .describe("両端を含む集計期間"),
    weekStart: weekday.describe("週の初めの曜日（0 は日曜、…、6 は土曜）"),
    weeklyLimitMinutes: z
      .union([z.literal(2400), z.literal(2640)], {
        error: "週の上限は 2400 分か 2640 分を指定してください",
      })
      .default(2400)
      .describe("週の法定労働時間（分）。40 時間は 2400、44 時間は 2640。省略時は 2400"),
    scheduledMinutes: scheduled.describe("1 日の所定労働時間（分）。日ごとに上書きできる"),
    averageWorkMinutes: z
      .int()
      .min(1)
      .describe("月平均の所定労働時間（分）。calendar の averageWorkMinutes"),
    overtimeExempt: z
      .boolean()
      .default(false)
      .describe("管理監督者なら true。時間外と法定休日の割増を除く。省略時は false"),
    payType: z
      .enum(["monthly", "daily", "hourly"])
      .default("monthly")
      .describe("給与の種類。monthly は月給（省略時）、daily は日給、hourly は時給"),
    days: z
      .array(workDay)
      .describe("初日を含む週の初めから最終日までの全日。最終日の勤務が翌日に続くときは翌日も必須"),
  }),
  run({ period, weekStart, scheduledMinutes, days, ...settings }) {
    const { start, end } = period;
    if (start < "0100-01-07" || end > "9999-12-29")
      throw new InputError(
        "前後の週を計算できる期間（0100-01-07〜9999-12-29）を指定してください",
        "period",
      );
    if (end < start || daysBetween(start, end) >= 61)
      throw new InputError("初日から 61 日以内の最終日を指定してください", "period.end");
    const first = weekBeginning(start, weekStart);
    const next = addDays(end, 1);
    const byDate = new Map<CalendarDate, AttendanceMonthDay>();
    for (const [index, row] of days.entries()) {
      const field = "days." + index;
      const {
        date,
        type,
        employed,
        onLeave,
        start,
        end,
        breaks,
        leave,
        specialLeavePaid,
        leaveMinutes,
      } = row;
      if (date < first || date > next)
        throw new InputError(`対象外の ${date} を取り除いてください`, field + ".date");
      if (byDate.has(date))
        throw new InputError(`${date} の記録を 1 件にまとめてください`, field + ".date");
      if (!start && (end || breaks.length))
        throw new InputError("退勤や休憩がある日は出勤時刻も指定してください", field + ".start");
      if (specialLeavePaid !== undefined && leave !== "special_leave")
        throw new InputError(
          "特別休暇の日だけ有給・無給を指定してください",
          field + ".specialLeavePaid",
        );
      if (leave && leaveMinutes)
        throw new InputError(
          "時間単位の有給休暇は leave を省いて指定してください",
          field + ".leaveMinutes",
        );
      byDate.set(date, {
        date,
        type,
        employed,
        onLeave,
        scheduledMinutes: row.scheduledMinutes ?? scheduledMinutes,
        day: {
          start: timestamp(date, start),
          end: timestamp(date, end),
          leave,
          specialLeavePaid,
          leaveMinutes,
          breaks: breaks.map((item) => ({
            start: timestamp(date, item.start)!,
            end: timestamp(date, item.end),
          })),
        },
      });
    }
    for (let day = first; day <= end; day = addDays(day, 1))
      if (!byDate.has(day)) throw new InputError(`${day} の記録を追加してください`, "days");
    const closingTime = byDate.get(end)!.day.end;
    if (closingTime && closingTime > timestamp(next, "00:00")! && !byDate.has(next))
      throw new InputError(`勤務が翌日に続くため、${next} の記録を追加してください`, "days");

    const input = {
      ...settings,
      weekStart,
      days: [...byDate.values()],
      now: new Date(timestamp(next, "48:00")!),
    };
    const result = calculateAttendanceMonth({ ...input, period });
    const problems = result.reasons;
    const warnings = result.warnings;
    // The first week's hours include these days, but the monthly calculation only reports issues inside its period.
    if (first < start) {
      const prefix = calculateAttendanceMonth({
        ...input,
        period: { start: first, end: addDays(start, -1) },
      });
      problems.push(...prefix.reasons);
      warnings.push(...prefix.warnings);
    }
    for (const [day, row] of byDate) {
      const previous = byDate.get(addDays(day, -1))?.day.end;
      if (previous && row.day.start && previous > row.day.start)
        problems.push(day + " 前の日の勤務と時刻が重なっています");
    }
    // The reference time is past the period, so a missing clock-out also looks longer than a day.
    const causes = problems.filter(
      (line) =>
        !line.endsWith("勤務が 24 時間を超えています") ||
        byDate.get(line.slice(0, 10) as CalendarDate)!.day.end,
    );
    const last = byDate.has(next) ? next : end;
    const completeWarnings = warnings.filter(
      (line) =>
        !line.endsWith("の週に法定休日がありません") ||
        daysBetween(line.slice(0, 10) as CalendarDate, last) >= 6,
    );
    const s = result.summary;
    return {
      result: {
        summary: problems.length
          ? null
          : {
              ...s,
              scheduledDays: String(s.scheduledDays),
              attendedDays: String(s.attendedDays),
              absentDays: String(s.absentDays),
              paidLeaveDays: String(s.paidLeaveDays),
              workedDays: String(s.workedDays),
            },
        days: result.days.map(
          ({
            date,
            type,
            scheduledMinutes,
            workedMinutes,
            withinMinutes,
            overtimeMinutes,
            holidayMinutes,
            nightMinutes,
            latenessMinutes,
          }) => ({
            date,
            type,
            scheduledMinutes,
            workedMinutes,
            withinMinutes,
            overtimeMinutes,
            holidayMinutes,
            nightMinutes,
            latenessMinutes,
          }),
        ),
        problems: messages(causes),
        warnings: messages(completeWarnings),
      },
    };
  },
});

const summarySchema = z.strictObject({
  workedMinutes: minutes.nullable().describe("実労働時間（分）。不明なら null。時給では必須"),
  workedDays: dayCount
    .optional()
    .describe("休日も含む出勤日数（整数の文字）。省略時は集計期間を 31 日までとして検査"),
  scheduledDays: dayCount.describe("所定労働日数（文字）"),
  attendedDays: dayCount.describe("出勤日数（文字）。半日出勤は 0.5 日"),
  absentDays: dayCount.describe("欠勤日数（文字）"),
  paidLeaveDays: dayCount.describe("有給休暇の日数（文字）。時間単位は除く"),
  paidLeaveMinutes: minutes.describe("時間単位の有給休暇（分）"),
  workedLeaveMinutes: minutes
    .optional()
    .describe("出勤日に取得した時間単位の有給休暇（分）。省略時は 0"),
  withinMinutes: minutes.describe("所定を超えた法定内残業（分）"),
  overtimeMinutes: minutes.describe("法定時間外の労働（分）。法定休日を除く"),
  scheduledOvertimeMinutes: minutes
    .optional()
    .describe("時間外のうち所定内の労働（分）。省略時は 0"),
  over60Minutes: minutes.describe("時間外のうち月 60 時間を超えた分"),
  holidayMinutes: minutes.describe("法定休日の労働（分）"),
  nightMinutes: minutes.describe("深夜の労働（分）。ほかの時間と重複して数える"),
  latenessMinutes: minutes.describe("遅刻・早退で所定に足りない時間（分）"),
  averageWorkMinutes: z.int().min(1).describe("月平均の所定労働時間（分）"),
});

const pay = defineOperation({
  name: "pay",
  title: "割増と控除",
  input: z.strictObject({
    month: yearMonth.describe("勤務した月（YYYY-MM）。割増率の表を選ぶ"),
    summary: summarySchema.describe("month が返した月の集計。日数は半日単位の文字、時間は分"),
    wage: z
      .discriminatedUnion("type", [
        z
          .strictObject({
            type: z.literal("monthly").describe("月給"),
            basePay: amount.describe("月の基本給（円）"),
          })
          .describe("月給の条件"),
        z
          .strictObject({
            type: z.enum(["daily", "hourly"]).describe("daily は日給、hourly は時給"),
            unitPay: amount.describe("日給は 1 日、時給は 1 時間の単価（円）"),
            dailyWorkMinutes: scheduled.describe("1 日の所定労働時間（分）"),
          })
          .describe("日給・時給の条件"),
      ])
      .describe("給与の種類と基本給または単価"),
    allowances: z
      .array(
        z
          .strictObject({
            amount: amount.describe("手当の月額（円）"),
            excludedAs: z
              .enum([
                "family",
                "commuting",
                "separation",
                "education",
                "housing",
                "temporary",
                "over_one_month",
              ])
              .optional()
              .describe(
                "割増の基礎から外す理由。family は家族、commuting は通勤、separation は別居、education は子女教育、housing は住宅、temporary は臨時、over_one_month は 1 か月を超える期間ごとの賃金。省略時は基礎に含める",
              ),
          })
          .describe("毎月の手当 1 件"),
      )
      .default([])
      .describe("固定残業代を除く手当の一覧。省略時は空"),
    fixedOvertimePay: amount.default(0n).describe("固定残業代の月額（円）。省略時は 0"),
    absenceBase: amount
      .optional()
      .describe("月給の欠勤・遅刻早退の控除に使う月額（円）。省略時は割増の基礎"),
  }),
  run({ month, summary, wage, allowances, fixedOvertimePay, absenceBase }) {
    if (wage.type !== "monthly" && absenceBase !== undefined)
      throw new InputError("欠勤の控除の基礎は月給の場合だけ指定してください", "absenceBase");
    if (wage.type === "hourly" && summary.workedMinutes === null)
      throw new InputError("時給の場合は実労働時間を分で指定してください", "summary.workedMinutes");
    const problems = attendanceProblems(summary);
    if (problems.length)
      throw new InputError(
        problems.map((message) => ({ field: "summary", code: "INVALID_INPUT", message })),
      );
    const terms =
      wage.type === "monthly"
        ? undefined
        : {
            payType: wage.type,
            dailyWorkMinutes: wage.dailyWorkMinutes,
            unitPay: wage.unitPay,
            commuteDaily: false,
          };
    const calculation = terms && calculateWage(terms, summary);
    const basePay = wage.type === "monthly" ? wage.basePay : calculation!.basePay;
    const premiumBase = allowances.reduce(
      (total, row) => (row.excludedAs ? total : total + row.amount),
      terms ? 0n : basePay,
    );
    const field = terms ? "wage.unitPay" : "wage.basePay";
    if (premiumBase > Number.MAX_SAFE_INTEGER)
      throw new InputError(
        "割増の基礎が扱える範囲を超えました。基本給と手当の合計を確認してください",
        "allowances",
      );
    let adjustment;
    try {
      adjustment = calculateAttendance(
        month,
        summary,
        premiumBase,
        fixedOvertimePay,
        terms,
        absenceBase,
      );
    } catch (error) {
      if (!(error instanceof PayrollTableMissingError)) throw error;
      throw new InputError(
        "割増率の表がある勤務月を指定してください（" + month + " は対象外です）",
        "month",
        "UNSUPPORTED_PERIOD",
      );
    }
    const { rates: table, within, overtimeDifference, holiday, night, deduction } = adjustment;
    const { overtime, over60, holiday: holidayRate, night: nightRate } = table;
    const payLines = [
      { key: "paid_leave", name: "有給休暇", amount: calculation?.paidLeave ?? 0n },
      { key: "within", name: "法定内残業", amount: within },
      {
        key: "overtime",
        name: fixedOvertimePay ? "時間外（固定残業代を超えた分）" : "時間外",
        amount: overtimeDifference,
      },
      { key: "holiday", name: "法定休日", amount: holiday },
      { key: "night", name: "深夜", amount: night },
      { key: "absence", name: terms ? "遅刻早退" : "欠勤・遅刻早退", amount: -deduction },
    ].filter((line) => line.amount !== 0n);
    const payLinesTotal = payLines.reduce((total, line) => total + line.amount, 0n);
    if (
      [basePay, payLinesTotal, ...payLines.map((line) => line.amount)].some(
        (value) => !Number.isSafeInteger(Number(value)),
      )
    )
      throw new InputError(
        "計算した金額が扱える範囲を超えました。単価・手当・集計を確認してください",
        field,
      );
    return {
      result: {
        basePay,
        premiumBase,
        rates: { overtime, over60, holiday: holidayRate, night: nightRate },
        payLines,
        payLinesTotal,
      },
      basis: [premiumBasis(table)],
    };
  },
});

const overtimeLimit = defineOperation({
  name: "overtime-limit",
  title: "時間外の上限",
  input: z.strictObject({
    month: yearMonth.describe("上限を確かめる月（YYYY-MM）"),
    history: z
      .array(
        z
          .strictObject({
            month: yearMonth.describe("勤務した月（YYYY-MM）"),
            overtimeMinutes: minutes.max(31 * 1440).describe("法定休日を除く時間外労働（分）"),
            holidayMinutes: minutes.max(31 * 1440).describe("法定休日の労働（分）"),
          })
          .describe("1 か月の集計"),
      )
      .min(1)
      .max(24)
      .describe(
        "対象月を含む 1〜24 件の月別集計。重複と未来の月は不可。年の起点からと直近 6 か月を含める。無い月は 0 分",
      ),
    agreement: z
      .strictObject({
        startMonth: z.int().min(1).max(12).describe("協定の 1 年が始まる月（1〜12）"),
        specialClause: z.boolean().describe("特別条項がある場合は true"),
        monthlyLimitMinutes: z
          .int()
          .min(1)
          .max(5999)
          .default(2700)
          .describe("月の上限（分）。省略時は 2700。特別条項なしは 2700 以下、ありは 5999 以下"),
        yearlyLimitMinutes: z
          .int()
          .min(1)
          .max(43200)
          .default(21600)
          .describe("年の上限（分）。省略時は 21600。特別条項なしは 21600 以下、ありは 43200 以下"),
      })
      .describe("36 協定の起点・特別条項・上限"),
  }),
  run({ month, history, agreement }) {
    const { startMonth, specialClause, monthlyLimitMinutes, yearlyLimitMinutes } = agreement;
    if (!specialClause && monthlyLimitMinutes > 2700)
      throw new InputError(
        "特別条項がない場合は月の上限を 2700 分以下にしてください",
        "agreement.monthlyLimitMinutes",
      );
    if (!specialClause && yearlyLimitMinutes > 21600)
      throw new InputError(
        "特別条項がない場合は年の上限を 21600 分以下にしてください",
        "agreement.yearlyLimitMinutes",
      );
    const seen = new Set<string>();
    for (const [index, row] of history.entries()) {
      if (row.month > month)
        throw new InputError("対象月より後の月を取り除いてください", `history.${index}.month`);
      if (seen.has(row.month))
        throw new InputError("同じ月の集計を 1 件にまとめてください", `history.${index}.month`);
      seen.add(row.month);
    }
    if (!seen.has(month)) throw new InputError(`${month} の集計を追加してください`, "history");
    if (month < "0002-01")
      throw new InputError("前年も計算できる 0002 年以降の月を指定してください", "month");
    const warnings = overtimeLimits(month, history, {
      overtimeStartMonth: startMonth,
      overtimeSpecialClause: specialClause,
      overtimeMonthlyLimitMinutes: monthlyLimitMinutes,
      overtimeYearlyLimitMinutes: yearlyLimitMinutes,
    }).map(({ kind, state, minutes, limit, months }) => {
      const period = {
        monthly: "今月の時間外",
        yearly: "年の累計",
        combined: "今月の法定休日込み",
        average: `直近${months}か月の平均`,
        monthsOver45: "年の45時間超",
      }[kind];
      const value = Number.isInteger(minutes) ? minutes : Math.trunc(minutes) + 1;
      const unit = kind === "monthsOver45" ? "times" : "minutes";
      const display =
        unit === "times"
          ? `${value}回`
          : `${Math.trunc(value / 60)}時間${value % 60 ? (value % 60) + "分" : ""}`;
      return {
        kind,
        state,
        value,
        limit,
        unit,
        months,
        message: `${period} ${display} · ${state === "over" ? "超過" : "上限に近い"}`,
      };
    });
    return { result: { over: warnings.some((row) => row.state === "over"), warnings } };
  },
});

const hours = z.int().min(60).multipleOf(60);
const paidLeave = defineOperation({
  name: "paid-leave",
  title: "有給休暇",
  input: z.strictObject({
    asOf: date.describe("残りを計算する日（YYYY-MM-DD）。この日までの取得を数える"),
    hiredOn: date.describe("入社日（YYYY-MM-DD）。初回付与の起点"),
    commonGrantDay: z
      .string()
      .regex(/^\d{2}-\d{2}$/, "付与日は MM-DD で指定してください")
      .refine((value) => isCalendarDate("2000-" + value), "実在する月日を指定してください")
      .optional()
      .describe("会社でそろえた付与日（MM-DD）。省略時は個別の付与日"),
    weekdays: z.int().min(1).max(7).describe("週の所定労働日数（1〜7 日）"),
    weeklyMinutes: z.int().min(0).describe("週の所定労働時間（分）。法定の日数の判定に使う"),
    dayMinutes: hours.describe("時間単位の有給休暇で 1 日に当たる時間（分）。60 の倍数"),
    grants: z
      .array(
        z
          .strictObject({
            baseOn: date.describe("付与の基準日（YYYY-MM-DD）"),
            days: dayCount.describe("付与した日数（半日単位の文字）"),
            source: z
              .enum(["statutory", "opening", "manual"])
              .default("statutory")
              .describe(
                "statutory は法定付与（省略時）、opening は導入時の残高、manual は独自の付与",
              ),
            statutoryDays: dayCount
              .optional()
              .describe(
                "付与のうち法定分の日数（文字）。省略時は statutory なら days、ほかは未指定",
              ),
            openingUsed: dayCount
              .optional()
              .describe("導入時点で取得済みの日数（文字）。opening だけ指定可。省略時は 0"),
            expiresOn: date
              .optional()
              .describe("有効期限の最終日（YYYY-MM-DD）。省略時は付与の 2 年後の応当日の前日"),
          })
          .describe("1 回の付与"),
      )
      .describe("付与の一覧。古い付与から使う"),
    uses: z
      .array(
        z.union(
          [
            z
              .strictObject({
                date: date.describe("取得日（YYYY-MM-DD）"),
                leave: z
                  .enum(["paid_leave", "half_paid_leave"])
                  .describe("paid_leave は 1 日、half_paid_leave は半日"),
              })
              .describe("日単位の取得"),
            z
              .strictObject({
                date: date.describe("取得日（YYYY-MM-DD）"),
                minutes: hours.describe("時間単位の取得時間（分）。60 の倍数"),
              })
              .describe("時間単位の取得"),
          ],
          {
            error:
              "取得日と、paid_leave・half_paid_leave のいずれかの区分または 60 分単位の取得時間だけを指定してください",
          },
        ),
      )
      .describe("取得の一覧。1 日・半日の区分か、時間単位の分を指定"),
  }),
  run({ asOf, hiredOn, commonGrantDay, weekdays, weeklyMinutes, dayMinutes, grants, uses }) {
    if (hiredOn < "0100-01-01" || hiredOn > "9998-12-31")
      throw new InputError(
        "付与日を計算できる入社日（0100〜9998 年）を指定してください",
        "hiredOn",
      );
    if (asOf > "9998-12-31")
      throw new InputError("次の付与日を計算できる 9998 年までの日付を指定してください", "asOf");
    const granted = grants.map(
      ({ baseOn, days, source, statutoryDays, openingUsed, expiresOn }, index) => {
        const field = "grants." + index;
        if (baseOn < "0100-01-01" || (!expiresOn && baseOn > "9997-12-31"))
          throw new InputError(
            "付与日を確認し、2 年後が範囲外の場合は有効期限を指定してください",
            field + ".baseOn",
          );
        if (expiresOn && expiresOn < baseOn)
          throw new InputError("有効期限は付与日以降にしてください", field + ".expiresOn");
        if (openingUsed !== undefined && source !== "opening")
          throw new InputError(
            "取得済みの日数は導入時の残高だけに指定してください",
            field + ".openingUsed",
          );
        if (openingUsed && openingUsed > days)
          throw new InputError(
            "取得済みの日数は付与日数以下にしてください",
            field + ".openingUsed",
          );
        if (statutoryDays !== undefined && statutoryDays > days)
          throw new InputError("法定分は付与日数以下にしてください", field + ".statutoryDays");
        return {
          baseOn,
          days,
          source,
          expiresOn: expiresOn ?? leaveExpiry(baseOn),
          statutoryDays: statutoryDays ?? (source === "statutory" ? days : null),
          openingUsed: openingUsed ?? 0,
        };
      },
    );
    const taken = uses
      .filter((row) => row.date <= asOf)
      .map((row) =>
        "leave" in row
          ? { date: row.date, days: paidDays(row.leave) }
          : { date: row.date, days: 0, minutes: row.minutes },
      );
    if (!Number.isSafeInteger(granted.reduce((total, row) => total + row.days * dayMinutes, 0)))
      throw new InputError(
        "付与日数と 1 日の分の積の合計が大きすぎます。1 日の分を確認してください",
        "dayMinutes",
      );
    const balance = leaveBalance(granted, taken, asOf, asOf, dayMinutes);
    const fiveDays = fiveDayPeriods(granted, taken, asOf).map(
      ({ start, through, required, taken, remaining }) => ({
        start,
        through,
        requiredDays: String(required),
        takenDays: String(taken),
        remainingDays: String(remaining),
        met: remaining === 0,
      }),
    );
    let next;
    try {
      next = proposeLeave({
        hiredOn,
        today: asOf,
        monthDay: commonGrantDay ?? null,
        weekdays,
        weeklyMinutes,
        granted,
      });
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      throw new InputError(
        "次の付与日が 9999 年までに収まるように入社日と計算日を確認してください",
        "asOf",
      );
    }
    return {
      result: {
        remainingDays: String(balance.remaining),
        remainingMinutes: balance.remainingMinutes,
        expiringDays: String(balance.expiring),
        expiringMinutes: balance.expiringMinutes,
        shortages: balance.shortages.map((row) => ({ ...row, days: String(row.days) })),
        fiveDays,
        nextGrant: { baseOn: next.baseOn, round: next.round, days: String(next.days) },
      },
    };
  },
});

export const attendancePart: Part = {
  name: "attendance",
  title: "勤怠の計算",
  version: "1.0.0",
  operations: [calendar, month, pay, overtimeLimit, paidLeave],
  periods: [holidays, ...ATTENDANCE_TABLES.map(premiumBasis)],
};
