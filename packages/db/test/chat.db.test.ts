import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  deliverChatNotifications,
  getChatSettings,
  loadActionCenter,
  queueChatDeadlines,
  queueChatEvent,
  queueNotification,
  requestChatTest,
  setCompanyFeature,
  stopChatNotifications,
} from "../src";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";

const actor = "owner@example.com";
const app = "https://example.test";
const webhook = "https://hooks.slack.com/services/demo/example/test";
const rollback = new Error("rollback");
function form(...selected: string[]) {
  const data = new FormData();
  data.set("service", "slack");
  data.set("destination", webhook);
  for (const item of selected) data.append("category", item);
  return data;
}

describe.skipIf(!hasTestDatabase)("chat notifications", () => {
  beforeEach(() => {
    vi.stubEnv(
      "NIHO_FINANCE_PERSONAL_DATA_KEYS",
      JSON.stringify({
        active: "test",
        keys: { test: Buffer.alloc(32, 1).toString("base64url") },
      }),
    );
  });
  afterEach(() => vi.unstubAllEnvs());

  it("activates after the test and only sends selected counts once", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementation(() => Promise.resolve(new Response("ok")));
    await expect(
      testPrisma().$transaction(async (tx) => {
        await expect(requestChatTest(tx, form("approval"), actor)).rejects.toThrow();
        await setCompanyFeature(tx, "chatNotifications", true, { actor });
        await requestChatTest(tx, form("approval"), actor);
        await queueChatEvent(tx, "approval", "before");
        expect(await tx.chatEvent.count()).toBe(0);
        await deliverChatNotifications(tx, app, fetcher);
        expect(await getChatSettings(tx)).toMatchObject({
          testResult: "sent",
          destination: { service: "slack", suffix: "test" },
        });
        const recipient = await tx.user.findFirstOrThrow({ where: { role: "owner" } });
        const event = {
          kind: "approval_requested" as const,
          recipientId: recipient.id,
          eventKey: "fictional-request",
          detail: "架空の氏名・題名・金額 789 円",
        };
        await queueNotification(tx, event);
        await queueNotification(tx, event);
        await queueNotification(tx, { ...event, kind: "attendance_correction_requested" });
        await queueChatEvent(tx, "deposit", "excluded");
        expect(await tx.chatEvent.count()).toBe(2);
        await deliverChatNotifications(tx, app, fetcher);
        await deliverChatNotifications(tx, app, fetcher);
        expect(fetcher).toHaveBeenCalledTimes(2);
        expect(fetcher.mock.calls[1]?.[1]?.body).toBe(
          JSON.stringify({
            text: "承認待ちの申請が 2 件あります\nhttps://example.test/actions",
          }),
        );
        const audit = await tx.auditLog.findMany({ where: { action: "company.chat" } });
        expect(JSON.stringify(audit)).not.toMatch(/hooks.slack|氏名|題名|789 円/);
        await setCompanyFeature(tx, "chatNotifications", false, { actor });
        await queueChatEvent(tx, "approval", "disabled");
        expect((await getChatSettings(tx)).destination?.suffix).toBe("test");
        expect(await tx.chatEvent.count()).toBe(2);
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });

  it("stops, exposes the warning to owners, and recovers only the last day", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementation(() => Promise.resolve(new Response("ok")));
    await expect(
      testPrisma().$transaction(async (tx) => {
        await setCompanyFeature(tx, "chatNotifications", true, { actor });
        await requestChatTest(tx, form("deposit"), actor);
        await deliverChatNotifications(tx, app, fetcher);
        await queueChatEvent(tx, "deposit", "old");
        fetcher.mockResolvedValueOnce(new Response(null, { status: 403 }));
        await deliverChatNotifications(tx, app, fetcher);
        await tx.chatEvent.updateMany({ data: { createdAt: new Date("2000-01-01") } });
        await queueChatEvent(tx, "deposit", "recent");
        await deliverChatNotifications(tx, app, fetcher);
        expect(fetcher).toHaveBeenCalledTimes(2);
        expect((await getChatSettings(tx)).stopped).toBe(true);
        for (const commentRole of ["owner", "accountant"] as const) {
          const center = await loadActionCenter(tx, "2026-12-31", { commentRole });
          expect(center.items.some((item) => item.key === "chat-failure")).toBe(
            commentRole === "owner",
          );
        }
        await requestChatTest(tx, form("deposit"), actor);
        await deliverChatNotifications(tx, app, fetcher);
        expect(fetcher.mock.calls[3]?.[1]?.body).toContain("入金が 1 件");
        await stopChatNotifications(tx, actor);
        expect((await getChatSettings(tx)).destination).toBeNull();
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });

  it("retries with increasing intervals up to five attempts", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("ok"))
      .mockImplementation(() => Promise.resolve(new Response(null, { status: 503 })));
    await expect(
      testPrisma().$transaction(async (tx) => {
        await setCompanyFeature(tx, "chatNotifications", true, { actor });
        await requestChatTest(tx, form("failure"), actor);
        await deliverChatNotifications(tx, app, fetcher);
        await queueChatEvent(tx, "failure", "test");
        let delay = 0;
        for (let attempt = 1; attempt <= 5; attempt++) {
          const now = Date.now();
          await deliverChatNotifications(tx, app, fetcher);
          const event = await tx.chatEvent.findFirstOrThrow();
          expect(event.attempts).toBe(attempt);
          expect(event.nextAttemptAt.getTime() - now).toBeGreaterThan(delay);
          delay = event.nextAttemptAt.getTime() - now;
          await deliverChatNotifications(tx, app, fetcher);
          expect(fetcher).toHaveBeenCalledTimes(attempt + 1);
          await tx.chatEvent.updateMany({ data: { nextAttemptAt: new Date(0) } });
        }
        expect(await tx.chatEvent.count({ where: { status: "failed" } })).toBe(1);
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });

  it("tries the test message again after a temporary failure, up to five times", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response("ok"))
      .mockImplementation(() => Promise.resolve(new Response(null, { status: 503 })));
    await expect(
      testPrisma().$transaction(async (tx) => {
        await setCompanyFeature(tx, "chatNotifications", true, { actor });
        await requestChatTest(tx, form("deposit"), actor);
        await deliverChatNotifications(tx, app, fetcher);
        expect(await getChatSettings(tx)).toMatchObject({
          testResult: "retrying",
          destination: null,
          categories: ["deposit"],
        });
        const retry = () => tx.chatSettings.updateMany({ data: { candidateNextAt: new Date(0) } });
        await deliverChatNotifications(tx, app, fetcher);
        expect(fetcher).toHaveBeenCalledTimes(1);
        await retry();
        await deliverChatNotifications(tx, app, fetcher);
        expect((await getChatSettings(tx)).testResult).toBe("sent");

        await requestChatTest(tx, form("approval", "deposit"), actor);
        let delay = 0;
        for (let attempt = 1; attempt <= 6; attempt++) {
          const now = Date.now();
          await deliverChatNotifications(tx, app, fetcher);
          const { candidateNextAt } = await tx.chatSettings.findFirstOrThrow();
          if (attempt < 5) {
            expect(candidateNextAt!.getTime() - now).toBeGreaterThan(delay);
            delay = candidateNextAt!.getTime() - now;
            await retry();
          } else expect(candidateNextAt).toBeNull();
        }
        expect(fetcher).toHaveBeenCalledTimes(7);
        // The saved destination and its kinds stay in use.
        expect(await getChatSettings(tx)).toMatchObject({
          testResult: "failed",
          destination: { suffix: "test" },
          categories: ["deposit"],
        });
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });

  it("keeps the caller's write when the event cannot be queued", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementation(() => Promise.resolve(new Response("ok")));
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(
      testPrisma().$transaction(async (tx) => {
        await setCompanyFeature(tx, "chatNotifications", true, { actor });
        await requestChatTest(tx, form("approval"), actor);
        await deliverChatNotifications(tx, app, fetcher);
        await tx.$executeRaw`ALTER TABLE chat_event ADD CONSTRAINT chat_down CHECK (kind = 'none')`;
        const recipient = await tx.user.findFirstOrThrow({ where: { role: "owner" } });
        const before = await tx.notification.count();
        await queueNotification(tx, {
          kind: "approval_requested",
          recipientId: recipient.id,
          eventKey: "fictional-request",
          detail: "架空の申請",
        });
        expect(await tx.notification.count()).toBe(before + 1);
        expect(await tx.chatEvent.count()).toBe(0);
        expect(log).toHaveBeenCalledTimes(1);
        throw rollback;
      }),
    ).rejects.toBe(rollback);
    log.mockRestore();
  });

  it("queues nothing for an event that waits while the feature is turned off", async () => {
    const prisma = testPrisma();
    const { id: companyId } = await prisma.company.findFirstOrThrow({ select: { id: true } });
    const feature = (chatNotificationsEnabled: boolean) =>
      prisma.company.update({ where: { id: companyId }, data: { chatNotificationsEnabled } });
    await feature(true);
    await prisma.chatSettings.create({
      data: { companyId, destination: "fictional", categories: ["deposit"] },
    });
    try {
      let waiting: Promise<unknown> = Promise.resolve();
      await prisma.$transaction(async (tx) => {
        await setCompanyFeature(tx, "chatNotifications", false, { actor });
        waiting = queueChatEvent(prisma, "deposit", "late");
        await vi.waitFor(
          async () => {
            const [{ blocked }] = await prisma.$queryRaw<[{ blocked: bigint }]>`
              SELECT count(*) AS blocked FROM pg_stat_activity
              WHERE datname = current_database() AND wait_event_type = 'Lock'`;
            expect(blocked).toBeGreaterThan(0n);
          },
          { timeout: 4000 },
        );
      });
      await waiting;
      expect(await prisma.chatEvent.count()).toBe(0);
    } finally {
      await prisma.chatEvent.deleteMany();
      await prisma.chatSettings.deleteMany();
      await feature(false);
    }
  });

  it("shares the room and account limits with test messages", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementation(() => Promise.resolve(Response.json({ message_id: "1" })));
    await expect(
      testPrisma().$transaction(async (tx) => {
        await setCompanyFeature(tx, "chatNotifications", true, { actor });
        const input = form("failure");
        input.set("service", "chatwork");
        input.set("destination", "fictional-token");
        input.set("room", "42");
        await requestChatTest(tx, input, actor);
        await deliverChatNotifications(tx, app, fetcher);
        const { scope } = await tx.chatAttempt.findFirstOrThrow();
        const rows = Array.from({ length: 9 }, (_, i) => ({
          id: "attempt-" + i,
          scope,
          sentAt: new Date(),
        }));
        await tx.chatAttempt.createMany({ data: rows });
        await queueChatEvent(tx, "failure", "blocked");
        await deliverChatNotifications(tx, app, fetcher);
        expect(fetcher).toHaveBeenCalledTimes(1);
        await tx.chatAttempt.updateMany({ data: { sentAt: new Date(Date.now() - 20_000) } });
        await tx.chatAttempt.createMany({
          data: Array.from({ length: 290 }, (_, i) => ({
            id: "other-" + i,
            scope: "chatwork:another",
            sentAt: new Date(),
          })),
        });
        await deliverChatNotifications(tx, app, fetcher);
        expect(fetcher).toHaveBeenCalledTimes(1);
        await tx.chatAttempt.updateMany({ data: { sentAt: new Date(0) } });
        await deliverChatNotifications(tx, app, fetcher);
        expect(fetcher).toHaveBeenCalledTimes(2);
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });

  it("帳簿が切なら給与の期限を要対応へのリンクで知らせる", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response("ok"));
    await expect(
      testPrisma().$transaction(async (tx) => {
        await setCompanyFeature(tx, "chatNotifications", true, { actor });
        await requestChatTest(tx, form("deadline"), actor);
        await deliverChatNotifications(tx, app, fetcher);
        await tx.calendarItem.updateMany({ data: { completedAt: new Date() } });
        await tx.calendarItem.create({
          data: {
            id: "sample-deadline",
            kind: "filing",
            title: "架空の届出",
            ruleKey: "payroll.bonus_report.example",
            dueDate: new Date("2027-06-30"),
          },
        });
        await queueChatDeadlines(tx, "2027-06-30");
        await tx.company.updateMany({ data: { booksEnabled: false } });
        await deliverChatNotifications(tx, app, fetcher);
        expect(fetcher.mock.calls[1]?.[1]?.body).toBe(
          JSON.stringify({
            text: "期限当日 1 件・期限超過 0 件\nhttps://example.test/actions",
          }),
        );
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });

  it("takes one daily snapshot of outstanding deadlines independently of mail", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementation(() => Promise.resolve(new Response("ok")));
    await expect(
      testPrisma().$transaction(async (tx) => {
        await setCompanyFeature(tx, "chatNotifications", true, { actor });
        await requestChatTest(tx, form("deadline"), actor);
        await deliverChatNotifications(tx, app, fetcher);
        await queueChatDeadlines(tx, "2026-12-31");
        const count = await tx.chatEvent.count();
        await queueChatDeadlines(tx, "2026-12-31");
        expect(await tx.chatEvent.count()).toBe(count);
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });
});
