import { loadOwnLeave } from "../leave-requests";
import { fromDbDate, todayInJapan } from "../dates";
import type { AiContext } from "../ai-tools";
import type { Db } from "../audit";

export async function aiAttendance(db: Db, ctx: AiContext) {
  const { user, enabled } = ctx;
  if (!user.employeeId) return { items: [], count: 0 };
  const leave =
    enabled.paidLeave && user.employee?.kind === "employee"
      ? await loadOwnLeave(db, user, user.employeeId)
      : null;
  const where = { employeeId: user.employeeId, requestedBy: user.id };
  const [corrections, count] = enabled.attendance
    ? await Promise.all([
        db.attendanceCorrection.findMany({
          where,
          select: { id: true, status: true, workDate: true },
          orderBy: { createdAt: "desc" },
          take: 50,
        }),
        db.attendanceCorrection.count({ where }),
      ])
    : [[], 0];
  const requests = leave?.requests ?? [];
  return {
    items: [
      ...requests.slice(0, 50).map((r) => ({
        kind: "leave",
        id: r.id,
        status: r.status,
        date: todayInJapan(r.createdAt),
      })),
      ...corrections.map((r) => ({
        kind: "correction",
        id: r.id,
        status: r.status,
        date: fromDbDate(r.workDate),
      })),
    ],
    count: requests.length + count,
  };
}
