import {
  canHandleCustomers,
  countNotificationFailures,
  loadActionCenter,
  type todayInJapan,
} from "@niho-finance/db";
import { mailSources } from "./mail/source";
import { cache } from "react";
import { currentUser, payrollVisibility } from "./authz";
import { timestampConfig } from "./timestamp/config";
import { readBackupStatus } from "./backup/status";
import { db } from "./data";

/** A request shares one action collection across the shell, home and action center. */
export const loadActions = cache(async (today: ReturnType<typeof todayInJapan>) => {
  const prisma = await db();
  const user = await currentUser();
  const owner = user.state === "registered" && user.role === "owner";
  const outside = owner ? (await readBackupStatus())?.outside : null;
  return loadActionCenter(prisma, today, {
    ...(await payrollVisibility()),
    ...(user.state === "registered" ? { commentRole: user.role } : {}),
    customerActorId:
      user.state === "registered" && user.role !== "employee" && canHandleCustomers(user)
        ? user.id
        : undefined,
    expenseApprovalActorId: user.state === "registered" ? user.id : undefined,
    showExpenseReportsToPay:
      user.state !== "unregistered" && (user.role === "owner" || user.role === "accountant"),
    notificationFailures: owner ? await countNotificationFailures(prisma) : 0,
    ...(outside && outside !== "invalid"
      ? {
          offsiteLastAt: outside.lastAt ?? outside.since,
          ...(!outside.keyConfirmed && { offsiteUnconfirmedSince: outside.since }),
        }
      : {}),
    timestamp: timestampConfig(),
    ...(user.state === "registered" &&
      (owner || user.role === "accountant") && { mailStatus: (await mailSources(prisma)).status }),
  });
});
