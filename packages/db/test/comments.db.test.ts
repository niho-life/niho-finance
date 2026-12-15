import { describe, expect, it } from "vitest";
import {
  listBookComments,
  loadActionCenter,
  loadCommentActions,
  postBookComment,
  registerDocument,
  resolveBookComment,
} from "../src";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";

describe.skipIf(!hasTestDatabase)("帳簿へのコメント", () => {
  it("moves the unresolved thread to the other side, queues notices and audits the resolution", async () => {
    const rollback = new Error("fixture rollback");
    await expect(
      testPrisma().$transaction(async (tx) => {
        const owner = await tx.user.create({
          data: {
            id: "book-comments-owner",
            email: "comment-owner@example.com",
            name: "担当者",
            role: "owner",
            acceptedAt: new Date(),
          },
        });
        const viewer = await tx.user.create({
          data: {
            id: "book-comments-viewer",
            email: "comment-viewer@example.com",
            name: "税理士",
            role: "viewer",
            acceptedAt: new Date(),
          },
        });
        const entry = await tx.journalEntry.findFirstOrThrow();
        const subject = { target: "entry" as const, targetId: entry.id };
        const journalCount = await tx.journalEntry.count();
        const threads = () => listBookComments(tx, "entry", entry.id);
        const threadId = await postBookComment(tx, viewer.id, {
          subject,
          body: "この取引の目的を確認できますか",
        });

        const first = await loadCommentActions(tx, "owner");
        expect(first).toEqual([
          expect.objectContaining({
            category: "record",
            label: "返信する",
            href: `/books/transactions/${entry.id}?reply=${threadId}`,
          }),
        ]);
        expect(await loadCommentActions(tx, "viewer")).toEqual([]);
        await expect(resolveBookComment(tx, viewer.id, { subject, threadId })).rejects.toThrow(
          "管理者と経理",
        );

        await postBookComment(tx, owner.id, { subject, threadId, body: "検証用の購入です" });
        expect(await loadCommentActions(tx, "owner")).toEqual([]);
        const advisor = await loadActionCenter(tx, "2026-12-15", { commentRole: "viewer" });
        expect(advisor.total).toBe(1);
        expect(advisor.items[0]).toMatchObject({ kind: "comment", status: "未解決" });
        expect((await threads())[0]?.posts.map((post) => post.name)).toEqual(["税理士", "担当者"]);
        expect(
          await tx.notification.count({
            where: {
              kind: "comment_received",
              resourceId: threadId,
              recipientId: { in: [owner.id, viewer.id] },
            },
          }),
        ).toBe(2);

        await resolveBookComment(tx, owner.id, { subject, threadId });
        expect(await loadCommentActions(tx, "viewer")).toEqual([]);
        expect((await threads())[0]?.resolved).toBe(true);
        await expect(
          postBookComment(tx, viewer.id, { subject, threadId, body: "返信の再送" }),
        ).rejects.toThrow("解決済み");
        expect(await tx.journalEntry.count()).toBe(journalCount);
        const audit = await tx.auditLog.findMany({
          where: { entity: "comment", actor: { in: [owner.email, viewer.email] } },
          orderBy: [{ at: "asc" }, { id: "asc" }],
        });
        expect(audit.map((event) => event.action)).toEqual([
          "comment.post",
          "comment.post",
          "comment.resolve",
        ]);
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });

  it("keeps closing threads scoped to the selected step and files under the record category", async () => {
    const rollback = new Error("fixture rollback");
    await expect(
      testPrisma().$transaction(async (tx) => {
        const user = await tx.user.create({
          data: {
            id: "book-comments-steps",
            email: "comment-steps@example.com",
            role: "owner",
            acceptedAt: new Date(),
          },
        });
        const fiscalYear = await tx.fiscalYear.findFirstOrThrow();
        const { document } = await registerDocument(
          tx,
          {
            storageKey: "documents/test/comment-target.pdf",
            sha256: "e".repeat(64),
            mime: "application/pdf",
            byteSize: 1048,
            originalName: "コメント検証の証憑.pdf",
            source: "upload",
          },
          { actor: user.email },
        );
        const closingSubject = {
          target: "closing" as const,
          targetId: fiscalYear.id,
          step: "balances" as const,
        };
        const threadId = await postBookComment(tx, user.id, {
          subject: closingSubject,
          body: "残高を確認してください",
        });
        await postBookComment(tx, user.id, {
          subject: { target: "document", targetId: document.id },
          body: "証憑を確認してください",
        });
        await expect(
          postBookComment(tx, user.id, {
            subject: { ...closingSubject, step: "closing" },
            threadId,
            body: "別の手順への返信",
          }),
        ).rejects.toThrow("見つかりません");
        const rows = await loadCommentActions(tx, "viewer");
        expect(rows.find((row) => row.category === "deadline")?.href).toContain(
          `year=${fiscalYear.no}`,
        );
        expect(rows.find((row) => row.category === "record")?.href).toContain(
          `/books/evidence/${document.id}`,
        );
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });
});
