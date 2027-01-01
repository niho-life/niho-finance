import { payrollEntrySelect, payrollRedactions, type PayrollVisibility } from "./payroll-privacy";
import { z } from "zod";
import type { ActionItem } from "./action-center";
import { appendAuditLog, type Db } from "./audit";
import { todayInJapan } from "./dates";
import { isDocumentDiscarded } from "./document-discarded";
import { SettingsError } from "./errors";
import { newId } from "./ids";
import { queueNotification } from "./notifications";
import type { CommentTarget, UserRole } from "./prisma";
import { runInTransaction, type Tx } from "./transaction";
import { YEAR_END_STEP_LABELS, type YearEndStepKey } from "./year-end-labels";

const commentId = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/u);
const targetSchema = z.discriminatedUnion("target", [
  z.object({ target: z.literal("entry"), targetId: commentId }),
  z.object({ target: z.literal("document"), targetId: commentId }),
  z.object({
    target: z.literal("closing"),
    targetId: commentId,
    step: z.enum(Object.keys(YEAR_END_STEP_LABELS) as YearEndStepKey[]),
  }),
]);
export type BookCommentTarget = z.output<typeof targetSchema>;

const postSchema = z.object({
  subject: targetSchema,
  threadId: commentId.optional(),
  body: z
    .string()
    .trim()
    .min(1, "コメントを入力してください")
    .max(2000, "コメントは2000文字までです"),
});

async function commentAuthor(tx: Tx, authorId: string) {
  const user = await tx.user.findFirst({
    where: { id: authorId, isActive: true, role: { in: ["owner", "accountant", "viewer"] } },
    select: { id: true, email: true, role: true },
  });
  if (!user) throw new SettingsError("この利用者はコメントを書けません");
  return user;
}

async function assertTarget(db: Db, subject: BookCommentTarget): Promise<void> {
  const where = { id: subject.targetId };
  const count =
    subject.target === "closing"
      ? await db.fiscalYear.count({ where })
      : subject.target === "entry"
        ? await db.journalEntry.count({ where })
        : await db.document.count({ where: { ...where, discardedAt: null } });
  if (count === 0) throw new SettingsError("コメントの対象が見つかりません");
}

const subjectStep = (subject: BookCommentTarget) =>
  subject.target === "closing" ? subject.step : null;

async function lockThread(tx: Tx, threadId: string, subject: BookCommentTarget) {
  await tx.$queryRaw`SELECT "id" FROM "comment" WHERE "id" = ${threadId} FOR UPDATE`;
  const thread = await tx.comment.findFirst({
    where: {
      id: threadId,
      threadId: null,
      target: subject.target,
      targetId: subject.targetId,
      step: subjectStep(subject),
    },
    select: { id: true, resolvedAt: true },
  });
  if (!thread) throw new SettingsError("コメントのやりとりが見つかりません");
  return thread;
}

export async function postBookComment(db: Db, authorId: string, values: unknown): Promise<string> {
  const { subject, threadId, body } = postSchema.parse(values);
  return runInTransaction(db, async (tx) => {
    const author = await commentAuthor(tx, authorId);
    await assertTarget(tx, subject);
    if (threadId && (await lockThread(tx, threadId, subject)).resolvedAt) {
      throw new SettingsError("このやりとりは解決済みです。新しいコメントを書いてください");
    }
    const id = newId();
    const outside = author.role === "viewer";
    await tx.comment.create({
      data: {
        id,
        authorId,
        outside,
        body,
        threadId: threadId ?? null,
        target: subject.target,
        targetId: subject.targetId,
        step: subjectStep(subject),
      },
    });
    await appendAuditLog(tx, {
      actor: author.email,
      action: "comment.post",
      entity: "comment",
      entityId: id,
      after: { ...subject, threadId: threadId ?? id },
    });
    const recipients = await tx.user.findMany({
      where: {
        isActive: true,
        acceptedAt: { not: null },
        role: { in: outside ? ["owner", "accountant"] : ["viewer"] },
      },
      select: { id: true },
    });
    for (const recipient of recipients) {
      await queueNotification(tx, {
        recipientId: recipient.id,
        kind: "comment_received",
        eventKey: id,
        resourceId: threadId ?? id,
      });
    }
    return threadId ?? id;
  });
}

export async function resolveBookComment(db: Db, authorId: string, values: unknown): Promise<void> {
  const { subject, threadId } = postSchema
    .omit({ body: true })
    .extend({ threadId: commentId })
    .parse(values);
  await runInTransaction(db, async (tx) => {
    const author = await commentAuthor(tx, authorId);
    if (author.role === "viewer")
      throw new SettingsError("コメントを解決済みにできるのは管理者と経理です");
    const thread = await lockThread(tx, threadId, subject);
    if (thread.resolvedAt) return;
    const resolvedAt = new Date();
    await tx.comment.update({ where: { id: thread.id }, data: { resolvedAt } });
    await appendAuditLog(tx, {
      actor: author.email,
      action: "comment.resolve",
      entity: "comment",
      entityId: thread.id,
      after: { ...subject, resolvedAt: resolvedAt.toISOString() },
    });
  });
}

const postSelect = {
  id: true,
  body: true,
  createdAt: true,
  outside: true,
  author: { select: { name: true } },
} as const;
const newest = [{ createdAt: "desc" }, { id: "desc" }] as const;

export async function listBookComments(db: Db, target: CommentTarget, targetId: string) {
  if (target === "document" && (await isDocumentDiscarded(db, targetId))) return [];
  const rows = await db.comment.findMany({
    where: { target, targetId, threadId: null },
    orderBy: [...newest],
    select: {
      ...postSelect,
      resolvedAt: true,
      step: true,
      replies: { select: postSelect, orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
    },
  });
  return rows.map(({ id, resolvedAt, step, replies, ...root }) => ({
    id,
    step,
    resolved: resolvedAt !== null,
    posts: [{ id, ...root }, ...replies].map(({ author, createdAt, id: postId, body }) => ({
      id: postId,
      body,
      name: author.name ?? "名前未設定",
      publishedAt: createdAt.toISOString(),
    })),
  }));
}

export type BookCommentThread = Awaited<ReturnType<typeof listBookComments>>[number];

export async function loadCommentActions(
  db: Db,
  role: UserRole,
  options: PayrollVisibility = {},
): Promise<ActionItem[]> {
  if (role === "employee") return [];
  const roots = await db.comment.findMany({
    where: { threadId: null, resolvedAt: null },
    select: {
      id: true,
      target: true,
      targetId: true,
      step: true,
      outside: true,
      createdAt: true,
      replies: { orderBy: [...newest], take: 1, select: { outside: true, createdAt: true } },
    },
  });
  const needsReply = roots.filter(
    (root) => (root.replies[0]?.outside ?? root.outside) !== (role === "viewer"),
  );
  if (needsReply.length === 0) return [];
  const ids = (target: CommentTarget) =>
    needsReply.filter((row) => row.target === target).map((row) => row.targetId);
  const [entries, documents, fiscalYears] = await Promise.all([
    db.journalEntry.findMany({
      where: { id: { in: ids("entry") } },
      select: { ...payrollEntrySelect, description: true },
    }),
    db.document.findMany({
      where: { id: { in: ids("document") }, discardedAt: null },
      select: { id: true, originalName: true },
    }),
    db.fiscalYear.findMany({
      where: { id: { in: ids("closing") } },
      select: { id: true, no: true },
    }),
  ]);
  const labels = await payrollRedactions(db, entries, role === "viewer" ? {} : options);
  const entryNames = new Map(
    entries.map(({ id, description }) => [id, labels.get(id) ?? description]),
  );
  const documentNames = new Map(
    documents.map(({ id, originalName }) => [id, originalName ?? "証憑"]),
  );
  const yearNumbers = new Map(fiscalYears.map(({ id, no }) => [id, no]));

  return needsReply.flatMap((row): ActionItem[] => {
    const closing = row.target === "closing";
    const params = new URLSearchParams({ reply: row.id });
    const date = todayInJapan(row.replies[0]?.createdAt ?? row.createdAt);
    const subject = encodeURIComponent(row.targetId);
    let path: string;
    let title: string | undefined;
    if (closing) {
      const year = yearNumbers.get(row.targetId);
      if (!year || !row.step || !Object.hasOwn(YEAR_END_STEP_LABELS, row.step)) return [];
      params.set("tab", "year-end");
      params.set("year", String(year));
      path = "/closing";
      title = `第 ${year} 期 ${YEAR_END_STEP_LABELS[row.step as YearEndStepKey]}`;
    } else {
      path =
        row.target === "entry" ? `/books/transactions/${subject}` : `/books/evidence/${subject}`;
      title =
        row.target === "entry" ? entryNames.get(row.targetId) : documentNames.get(row.targetId);
    }
    if (!title) return [];
    return [
      {
        key: `comment:${row.id}`,
        kind: "comment",
        category: closing ? "deadline" : "record",
        date,
        title,
        status: "未解決",
        label: "返信する",
        href: `${path}?${params.toString()}`,
      },
    ];
  });
}
