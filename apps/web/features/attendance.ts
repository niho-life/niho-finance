import { workforceNav } from "./workforce-nav";
import type { Feature } from "./types";
import { attendanceResource, employeesResource } from "@niho-finance/api";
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

export const attendance: Feature = {
  scopes: [attendanceResource, employeesResource],
  nav: {
    ...workforceNav,
    personFirst: true,
    morePaths: ["/attendance", "/leave", "/employees"],
    selfService: [
      { href: "/me/attendance", label: "勤怠", enabled: true },
      { href: "/me/leave", label: "休暇", enabled: true },
    ],
  },
  hasAttendanceApprovals,
  hasLeaveApprovals,
};
