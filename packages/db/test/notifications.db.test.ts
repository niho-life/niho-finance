import { describe, expect, it } from "vitest";
import {
  claimNotificationDelivery,
  createUser,
  finishNotificationDelivery,
  queueNotification,
  setUserActive,
} from "../src";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";

describe.skipIf(!hasTestDatabase)("notification outbox", () => {
  it("deduplicates events, claims one delivery, retries known failures and skips disabled users", async () => {
    const db = testPrisma();
    const actor = "notification-test@example.com";
    const user = await createUser(db, { email: "notifications@example.com" }, { actor });
    await db.notification.updateMany({
      where: { recipientId: user.id, kind: "user_invited" },
      data: { status: "sent" },
    });
    const disabled = await createUser(
      db,
      { email: "notification-inactive@example.com" },
      { actor },
    );
    await db.notification.updateMany({
      where: { recipientId: disabled.id, kind: "user_invited" },
      data: { status: "sent" },
    });
    const event = {
      recipientId: user.id,
      kind: "approval_requested" as const,
      eventKey: "report-1",
    };
    await Promise.all([queueNotification(db, event), queueNotification(db, event)]);
    await queueNotification(db, { ...event, eventKey: "report-2" });
    await queueNotification(db, { ...event, recipientId: disabled.id });
    await setUserActive(db, { id: disabled.id, isActive: false }, { actor });
    // Other database specs may have queued real-time events in this shared test database.
    const now = new Date("2000-01-01T00:00:00Z");
    await db.notification.updateMany({
      where: { recipientId: user.id },
      data: { nextAttemptAt: now },
    });
    const claims = await Promise.all([
      claimNotificationDelivery(db, now),
      claimNotificationDelivery(db, now),
    ]);
    const delivery = claims.find((claim) => claim !== null);
    expect(claims.filter(Boolean)).toHaveLength(1);
    if (!delivery) throw new Error("notification was not claimed");
    expect(delivery.resourceIds).toHaveLength(2);
    await finishNotificationDelivery(db, delivery.id, now, "retry");
    expect(await claimNotificationDelivery(db, now)).toBeNull();
    const later = new Date(now.getTime() + 6 * 60_000);
    const retried = await claimNotificationDelivery(db, later);
    if (!retried) throw new Error("notification was not retried");
    expect(retried.resourceIds).toHaveLength(2);
    await finishNotificationDelivery(db, retried.id, later, "sent");
    await queueNotification(db, event);
    expect(await claimNotificationDelivery(db, later)).toBeNull();
    expect(
      await db.notification.count({ where: { recipientId: disabled.id, status: "skipped" } }),
    ).toBe(1);
    expect(
      await db.auditLog.count({
        where: { entity: "notification", entityId: retried.id, action: "notification.sent" },
      }),
    ).toBe(1);
    expect(
      await db.auditLog.findFirst({
        where: {
          entity: "notification",
          action: "notification.skipped",
          after: { path: ["recipientId"], equals: disabled.id },
        },
      }),
    ).toMatchObject({
      actor: "system",
      after: { recipientId: disabled.id, count: 1 },
      reason: "利用者が無効",
    });
  });
});
