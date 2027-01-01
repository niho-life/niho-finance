import { listPendingCorrections, listPendingLeaveRequests } from "@niho-finance/db";
import { cache } from "react";
import { currentUser } from "@/lib/authz";
import { db } from "@/lib/data";

/** 勤怠の修正の承認を待たせている人には、記録の対象外でも勤怠の入口を出す。 */
const hasAttendanceApprovals = cache(async () => {
  const user = await currentUser();
  return (
    user.state === "registered" &&
    !!user.id &&
    (await listPendingCorrections(await db(), user.id)).length > 0
  );
});

const hasLeaveApprovals = cache(async () => {
  const user = await currentUser();
  return (
    user.state === "registered" &&
    !!user.id &&
    (await listPendingLeaveRequests(await db(), user.id)).length > 0
  );
});

export const attendance = { hasAttendanceApprovals, hasLeaveApprovals };
