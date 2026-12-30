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
