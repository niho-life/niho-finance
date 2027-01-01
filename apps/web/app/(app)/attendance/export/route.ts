import {
  getPrismaClient,
  getCompanyFeatures,
  getWorkSettings,
  previewAttendanceClosing,
  recordExport,
  todayInJapan,
  totals,
} from "@niho-finance/db";
import { toCsv } from "@niho-finance/ledger";
import { CSV_CONTENT_TYPES } from "@niho-finance/ledger";
import { authorizeRoute, selfServiceIdentity } from "@/lib/authz";
import { textResponse } from "@/lib/pdf/download";
import { monthSelection, requestedMonth } from "@/components/attendance/month";
import { dayLabels, leaveLabels, timeLabel } from "@/components/attendance/time";

export async function GET(request: Request) {
  const denied = await authorizeRoute("accountant", { registerFirstOwner: false });
  if (denied) return denied;
  const query = new URL(request.url).searchParams;
  const month = requestedMonth(query.get("month"));
  const kind = query.get("kind");
  if (!month || (kind !== "days" && kind !== "summary")) return new Response(null, { status: 400 });
  const prisma = getPrismaClient();
  if (!(await getCompanyFeatures(prisma)).attendance) return new Response(null, { status: 404 });
  const actor = await selfServiceIdentity();
  const settings = await getWorkSettings(prisma, actor);
  const today = todayInJapan();
  const selection = monthSelection(month, today, settings.wageClosingDay);
  if (selection.month !== month) return new Response(null, { status: 400 });
  const { employees } = await previewAttendanceClosing(prisma, { actor, month });
  const times = [
    "労働（分）",
    "法定内（分）",
    "時間外（分）",
    "法定休日（分）",
    "深夜（分）",
    "遅刻早退（分）",
  ];
  const minutes = (d: ReturnType<typeof totals>) => [
    d.workedMinutes,
    d.withinMinutes,
    d.overtimeMinutes,
    d.holidayMinutes,
    d.nightMinutes,
    d.latenessMinutes,
  ];
  const rows = employees.flatMap((row) => {
    const name = row.name.trimStart();
    if (kind === "summary")
      return [
        [
          name,
          row.period.start,
          row.period.end,
          row.closed ? "締め済み" : "未締め",
          row.summary.attendedDays,
          row.summary.absentDays,
          row.summary.paidLeaveDays,
          row.summary.paidLeaveMinutes,
          ...minutes(totals(row.days)),
        ],
      ];
    return row.days
      .filter((d) => d.date <= today)
      .map((d) => {
        const record = row.records.find((r) => r.workDate === d.date);
        return [
          name,
          d.date,
          dayLabels[d.type],
          d.leaveMinutes
            ? "有給休暇・" + d.leaveMinutes / 60 + " 時間"
            : d.leave
              ? leaveLabels[d.leave] + (d.specialLeavePaid === false ? "・無給" : "")
              : "",
          timeLabel(record?.day.start ?? null, d.date),
          timeLabel(record?.day.end ?? null, d.date),
          record?.minutes?.break,
          ...minutes(d),
        ];
      });
  });
  const header =
    kind === "summary"
      ? ["従業員", "開始日", "終了日", "状態", "出勤日数", "欠勤日数", "有休日数", "有休（分）"]
      : ["従業員", "日付", "日の区分", "理由", "出勤", "退勤", "休憩（分）"];
  const csv = toCsv([[...header, ...times], ...rows]);
  const from = employees.map((r) => r.period.start).sort()[0] ?? selection.period.start;
  const to =
    employees
      .map((r) => r.period.end)
      .sort()
      .at(-1) ?? selection.period.end;
  await recordExport(
    prisma,
    { kind: "attendance-" + kind, format: "csv", from, to, encoding: "utf8" },
    { actor: actor.email },
  );
  return textResponse(csv, `attendance_${month}_${kind}.csv`, CSV_CONTENT_TYPES.utf8);
}
