import {
  canHandleCustomers,
  countNotificationFailures,
  loadActionCenter,
  type todayInJapan,
} from "@niho-finance/db";
import { cache } from "react";
import { currentUser, payrollVisibility } from "./authz";
import { timestampConfig } from "./timestamp/config";
import { readBackupStatus } from "./backup/status";
import { readUpdateStatus, updateAction } from "./update-status";
import { db } from "./data";

/** A request shares one action collection across the shell, home and action center. */
export const loadActions = cache(async (today: ReturnType<typeof todayInJapan>) => {
  const prisma = await db();
  const user = await currentUser();
  const owner = user.state === "registered" && user.role === "owner";
  const [backup, update] = owner ? await Promise.all([readBackupStatus(), readUpdateStatus()]) : [];
  const outside = backup?.outside;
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
    update: updateAction(update ?? null),
    ...(outside && outside !== "invalid"
      ? {
          offsiteLastAt: outside.lastAt ?? outside.since,
          ...(!outside.keyConfirmed && { offsiteUnconfirmedSince: outside.since }),
        }
      : {}),
    timestamp: timestampConfig(),
  });
});
