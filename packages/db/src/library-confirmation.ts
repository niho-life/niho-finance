import { addDays, isCalendarDate, type CalendarDate } from "@niho-finance/ledger";
import type { Db } from "./audit";
import { fromDbDateOrNull, toDbDate, todayInJapan } from "./dates";
import { SettingsError } from "./errors";
import { newId } from "./ids";
import {
  libraryReaders,
  libraryInclude,
  libraryScope,
  read,
  visible,
  type Item,
  type LibraryContext,
  type LibraryIdentity,
} from "./library";
import { snapshot } from "./library-body-write";
import type { LibraryKind } from "./library-rules";
import {
  audit,
  editable,
  LibraryVersionMoved,
  missing,
  write,
  type LibraryActor,
  type LibraryMutation,
} from "./library-write-common";
import { queueNotification } from "./notifications";
import type { Prisma } from "./prisma";
import { lockSettings, runInTransaction } from "./transaction";
import { userDisplayName } from "./users";

type Scope = Pick<LibraryContext, "tx" | "people" | "folders">;
type Audience = "readers" | "selected";
type RequestInput = {
  itemId: string;
  revision: number;
  audience: Audience;
  userIds?: string[];
  dueOn: CalendarDate | null;
};
const person = { select: { name: true, email: true } };
const version = { select: { no: true } };
const include = {
  targets: { select: { userId: true } },
  confirmations: { include: { user: person, version }, orderBy: { confirmedAt: "asc" } },
  creator: person,
  version,
} satisfies Prisma.LibraryConfirmationRequestInclude;
type Request = Prisma.LibraryConfirmationRequestGetPayload<{ include: typeof include }>;
const kind = "library_confirmation";

function candidates(ctx: Scope, item: Item, creatorId: string) {
  return libraryReaders(ctx, item).filter((p) => p.id !== creatorId && p.role !== "viewer");
}

type Recipients = Pick<Request, "targets" | "audience" | "createdById">;

function recipients(ctx: Scope, item: Item, request: Recipients) {
  const targets = new Set(request.targets.map((t) => t.userId));
  return candidates(ctx, item, request.createdById).filter(
    (p) => request.audience === "readers" || targets.has(p.id),
  );
}

function pending(
  ctx: Scope,
  item: Item,
  request: Recipients & { confirmations: { userId: string }[] },
) {
  const done = new Set(request.confirmations.map((c) => c.userId));
  return recipients(ctx, item, request).filter((p) => !done.has(p.id));
}

export function libraryConfirmationAudience(db: Db, user: LibraryIdentity, itemId: string) {
  return read(db, user, async (ctx) => {
    const item = await visible(ctx, itemId);
    if (!item?.currentVersionId || !ctx.canSet(item)) return null;
    return { people: candidates(ctx, item, user.id).map(({ id, name }) => ({ id, name })) };
  });
}

async function active(ctx: Scope, itemId: string) {
  return ctx.tx.libraryConfirmationRequest.findFirst({ where: { itemId, endedAt: null }, include });
}

async function manageable(ctx: LibraryContext, itemId: string, revision?: number) {
  const item = await editable(ctx, itemId, revision);
  if (!ctx.canSet(item) || !item.currentVersionId) missing();
  return item;
}

async function currentVersion(
  ctx: LibraryContext,
  item: Item,
  now: Date,
  viewed?: { id: string | null; seq?: number | null },
) {
  const body = await ctx.tx.libraryBody.findUnique({ where: { itemId: item.id } });
  const dirty = body && body.seq !== body.versionSeq;
  if (
    viewed !== undefined &&
    (viewed.id !== (dirty ? null : item.currentVersionId) || (dirty && viewed.seq !== body?.seq))
  )
    throw new LibraryVersionMoved();
  if (body?.editingUntil && body.editingUntil > now)
    throw new SettingsError(
      viewed === undefined
        ? "編集を終えてから求めてください"
        : "編集が終わってから確認してください",
    );
  if (body && dirty) return (await snapshot(ctx, body, now))!;
  if (!item.currentVersionId) missing();
  return ctx.tx.libraryVersion.findUniqueOrThrow({
    where: { id: item.currentVersionId },
    select: { id: true, no: true },
  });
}

export async function finishConfirmation(
  ctx: LibraryMutation,
  request: Pick<Request, "id" | "itemId">,
  remaining: string[],
  now: Date,
) {
  await ctx.tx.libraryConfirmationRequest.update({
    where: { id: request.id },
    data: { endedAt: now, endedById: ctx.actor.id, remaining },
  });
  await audit(ctx, request.itemId, "confirmation_ended", {
    requestId: request.id,
    count: remaining.length,
  });
}

function eventKey(requestId: string, userId: string) {
  return [kind, requestId, userId].join(":");
}

async function notify(
  ctx: Scope,
  request: Pick<Request, "id" | "itemId">,
  userId: string,
  suffix = "",
) {
  await queueNotification(ctx.tx, {
    recipientId: userId,
    kind,
    eventKey: eventKey(request.id, userId) + suffix,
    resourceId: request.itemId,
  });
}

export function requestLibraryConfirmation(
  db: Db,
  actor: LibraryActor,
  input: RequestInput,
  now = new Date(),
) {
  return write(db, actor, async (ctx) => {
    const { itemId, revision, audience, dueOn } = input;
    const item = await manageable(ctx, itemId, revision);
    if (dueOn !== null && (!isCalendarDate(dueOn) || dueOn < todayInJapan(now)))
      throw new SettingsError("期限は今日以降の日付を選んでください");
    const people = candidates(ctx, item, actor.id);
    const selected = new Set(input.userIds);
    const ids = people.map((p) => p.id).filter((id) => audience === "readers" || selected.has(id));
    if (audience === "selected" && ids.length !== selected.size)
      throw new SettingsError("確認を求められる人を選び直してください");
    if (!ids.length) throw new SettingsError("確認を求める人を選んでください");
    const { id: versionId } = await currentVersion(ctx, item, now);
    const previous = await active(ctx, itemId);
    if (previous)
      await finishConfirmation(
        ctx,
        previous,
        pending(ctx, item, previous).map((p) => p.id),
        now,
      );
    const id = newId();
    const request = await ctx.tx.libraryConfirmationRequest.create({
      data: {
        id,
        itemId,
        versionId,
        audience,
        dueOn: dueOn ? toDbDate(dueOn) : null,
        createdById: actor.id,
        createdAt: now,
        targets:
          audience === "selected"
            ? { createMany: { data: ids.map((userId) => ({ userId })) } }
            : undefined,
      },
    });
    for (const userId of ids) await notify(ctx, request, userId);
    await audit(ctx, itemId, "confirmation_requested", {
      requestId: id,
      versionId,
      audience,
      dueOn,
      count: ids.length,
    });
    return { id, count: ids.length };
  });
}

export function confirmLibraryItem(
  db: Db,
  actor: LibraryActor,
  { itemId, versionId, seq }: { itemId: string; versionId: string | null; seq?: number | null },
  now = new Date(),
) {
  return write(db, actor, async (ctx) => {
    const item = await visible(ctx, itemId);
    const request = item && (await active(ctx, itemId));
    if (!item || !request || !recipients(ctx, item, request).some((p) => p.id === actor.id))
      missing();
    const existing = request.confirmations.find((c) => c.userId === actor.id);
    if (existing) return { confirmedAt: existing.confirmedAt, versionNo: existing.version.no };
    const current = await currentVersion(ctx, item, now, { id: versionId, seq });
    if (current.no < request.version.no) throw new LibraryVersionMoved();
    await ctx.tx.libraryConfirmation.create({
      data: { requestId: request.id, userId: actor.id, versionId: current.id, confirmedAt: now },
    });
    await audit(ctx, itemId, "confirmed", { requestId: request.id, versionId: current.id });
    return { confirmedAt: now, versionNo: current.no };
  });
}

export function remindLibraryConfirmation(
  db: Db,
  actor: LibraryActor,
  { itemId }: { itemId: string },
  now = new Date(),
) {
  return write(db, actor, async (ctx) => {
    const item = await manageable(ctx, itemId);
    const request = await active(ctx, itemId);
    if (!request) missing();
    const today = todayInJapan(now);
    if (fromDbDateOrNull(request.remindedOn) === today)
      throw new SettingsError("今日はすでに知らせています");
    const people = pending(ctx, item, request);
    if (!people.length) throw new SettingsError("未確認の人はいません");
    await ctx.tx.libraryConfirmationRequest.update({
      where: { id: request.id },
      data: { remindedOn: toDbDate(today) },
    });
    for (const person of people) await notify(ctx, request, person.id, ":again:" + today);
    await audit(ctx, itemId, "confirmation_reminded", {
      requestId: request.id,
      count: people.length,
    });
    return { count: people.length };
  });
}

export function endLibraryConfirmation(
  db: Db,
  actor: LibraryActor,
  { itemId }: { itemId: string },
  now = new Date(),
) {
  return write(db, actor, async (ctx) => {
    const item = await manageable(ctx, itemId);
    const request = await active(ctx, itemId);
    if (!request) missing();
    await finishConfirmation(
      ctx,
      request,
      pending(ctx, item, request).map((p) => p.id),
      now,
    );
  });
}

async function history(ctx: LibraryContext, item: Item, requests: Request[]) {
  const ids = requests.flatMap((r) => (r.remaining as string[] | null) ?? []);
  const names = new Map(
    (
      await ctx.tx.user.findMany({
        where: { id: { in: ids } },
        select: { id: true, name: true, email: true },
      })
    ).map((user) => [user.id, userDisplayName(user)]),
  );
  const body = await ctx.tx.libraryBody.findUnique({
    where: { itemId: item.id },
    select: { seq: true, versionSeq: true },
  });
  const today = todayInJapan();
  return requests.map((request) => {
    const { id, createdAt, endedAt, versionId } = request;
    const remaining = endedAt
      ? (request.remaining as string[]).map((id) => ({ name: names.get(id)! }))
      : pending(ctx, item, request).map(({ name }) => ({ name }));
    return {
      id,
      versionNo: request.version.no,
      audience: request.audience as Audience,
      userIds: request.targets.map((t) => t.userId),
      dueOn: fromDbDateOrNull(request.dueOn),
      createdAt,
      endedAt,
      outdated: versionId !== item.currentVersionId || !!(body && body.seq !== body.versionSeq),
      remindedToday: fromDbDateOrNull(request.remindedOn) === today,
      confirmed: request.confirmations.map((c) => ({
        name: userDisplayName(c.user),
        at: c.confirmedAt,
        versionNo: c.version.no,
      })),
      pending: remaining,
    };
  });
}

export function libraryConfirmations(db: Db, user: LibraryIdentity, itemId: string) {
  return read(db, user, async (ctx) => {
    const item = await visible(ctx, itemId);
    if (!item?.currentVersionId) return null;
    const manage = ctx.canSet(item);
    const requests = await ctx.tx.libraryConfirmationRequest.findMany({
      where: { itemId, ...(manage ? {} : { endedAt: null }) },
      orderBy: [
        { endedAt: { sort: "desc", nulls: "first" } },
        { createdAt: "desc" },
        { id: "desc" },
      ],
      include,
    });
    const request = requests.find((r) => !r.endedAt);
    const confirmed = request?.confirmations.find((c) => c.userId === user.id);
    const mine =
      request && recipients(ctx, item, request).some((p) => p.id === user.id)
        ? {
            dueOn: fromDbDateOrNull(request.dueOn),
            requestedBy: userDisplayName(request.creator),
            confirmed: confirmed
              ? { at: confirmed.confirmedAt, versionNo: confirmed.version.no }
              : null,
          }
        : null;
    return { mine, requests: manage ? await history(ctx, item, requests) : null };
  });
}

export function libraryConfirmationCsvRows(
  db: Db,
  user: LibraryIdentity,
  { itemId, requestId }: { itemId: string; requestId: string },
) {
  return read(db, user, async (ctx) => {
    const item = await visible(ctx, itemId);
    if (!item || !ctx.canSet(item)) return null;
    const request = await ctx.tx.libraryConfirmationRequest.findFirst({
      where: { itemId, id: requestId },
      include,
    });
    if (!request) return null;
    const [entry] = await history(ctx, item, [request]);
    if (!entry) return null;
    return {
      itemName: item.name,
      versionNo: entry.versionNo,
      rows: [
        ...entry.confirmed.map(({ name, at, versionNo }) => ({
          name,
          status: "確認済み" as const,
          versionNo,
          confirmedAt: at,
        })),
        ...entry.pending.map(({ name }) => ({
          name,
          status: "未確認" as const,
          versionNo: null,
          confirmedAt: null,
        })),
      ],
    };
  });
}

async function openRequests(ctx: Scope, ids?: string[]) {
  return ctx.tx.libraryConfirmationRequest.findMany({
    where: { endedAt: null, item: { deletedAt: null }, itemId: ids ? { in: ids } : undefined },
    include: {
      targets: include.targets,
      confirmations: { select: { userId: true } },
      creator: person,
      item: { include: libraryInclude },
    },
    orderBy: [{ dueOn: { sort: "asc", nulls: "last" } }, { createdAt: "asc" }, { id: "asc" }],
  });
}

async function myPending(ctx: LibraryContext, ids?: string[]) {
  return (await openRequests(ctx, ids)).filter((r) =>
    pending(ctx, r.item, r).some((p) => p.id === ctx.actor.id),
  );
}

export async function pendingLibraryConfirmations(
  db: Db,
  user: LibraryIdentity,
  today = todayInJapan(),
) {
  // Every screen of the company asks this; most have nothing open.
  if (!(await db.libraryConfirmationRequest.findFirst({ where: { endedAt: null } }))) return [];
  return (await read(db, user, (ctx) => myPending(ctx), today)) ?? [];
}

export async function listMyLibraryConfirmations(
  db: Db,
  user: LibraryIdentity,
  today = todayInJapan(),
) {
  return (await pendingLibraryConfirmations(db, user, today)).map((r) => ({
    itemId: r.itemId,
    name: r.item.name,
    kind: r.item.kind as LibraryKind,
    dueOn: fromDbDateOrNull(r.dueOn),
    requestedBy: userDisplayName(r.creator),
  }));
}

export async function queueLibraryConfirmations(db: Db, now: Date) {
  await runInTransaction(db, async (tx) => {
    await lockSettings(tx, "library");
    const today = todayInJapan(now);
    const ctx = await libraryScope(tx, today);
    if (!ctx) return;
    for (const request of await openRequests(ctx)) {
      const due = fromDbDateOrNull(request.dueOn);
      const suffix =
        due && due < today ? ":after" : due && due === addDays(today, 1) ? ":before" : "";
      const people = pending(ctx, request.item, request);
      if (!people.length) continue;
      const initial = people.map((p) => eventKey(request.id, p.id));
      const keys = suffix ? [...initial, ...initial.map((key) => key + suffix)] : initial;
      const queued = await tx.notification.findMany({
        where: { kind, eventKey: { in: keys } },
        select: { eventKey: true, createdAt: true },
      });
      const told = new Map(queued.map((n) => [n.eventKey, todayInJapan(n.createdAt)]));
      for (const { id } of people) {
        const key = eventKey(request.id, id);
        const first = told.get(key);
        if (!first) await notify(ctx, request, id);
        // One mail on the day someone is first asked, however near the date is.
        else if (suffix && first < today && !told.has(key + suffix))
          await notify(ctx, request, id, suffix);
      }
    }
  });
}

export async function readLibraryNotices<T>(
  db: Db,
  recipientId: string,
  noticeKind: "library_confirmation" | "library_comment",
  ids: readonly (string | null)[],
  deliveryId: string | undefined,
  load: (ctx: LibraryContext, itemIds: string[], keys: Set<string> | null) => Promise<T[]>,
) {
  const user = await db.user.findUnique({
    where: { id: recipientId },
    select: { id: true, role: true },
  });
  if (!user) return [];
  return (
    (await read(db, user, async (ctx) => {
      const itemIds = ids.filter((id) => id !== null);
      const notices =
        deliveryId || noticeKind === "library_comment"
          ? await ctx.tx.notification.findMany({
              where: { deliveryId, recipientId, kind: noticeKind, resourceId: { in: itemIds } },
              select: { eventKey: true },
            })
          : null;
      const keys = notices && new Set(notices.map((n) => n.eventKey.split(":")[1]!));
      return load(ctx, itemIds, keys);
    })) ?? []
  );
}

export async function visibleLibraryConfirmationNotices(
  db: Db,
  recipientId: string,
  noticeKind: string,
  ids: readonly (string | null)[],
  deliveryId?: string,
) {
  if (noticeKind !== kind) return [];
  return readLibraryNotices(db, recipientId, kind, ids, deliveryId, async (ctx, itemIds, keys) => {
    const requests = await myPending(ctx, itemIds);
    return requests
      .filter((r) => !keys || keys.has(r.id))
      .map((r) => ({
        id: r.itemId,
        detail: r.item.name + (r.dueOn ? "　期限 " + fromDbDateOrNull(r.dueOn) : ""),
      }));
  });
}
