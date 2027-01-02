"use server";

import {
  createLibraryDoc,
  createLibrarySheet,
  startLibraryEdit,
  saveLibraryBody,
  touchLibraryEdit,
  endLibraryEdit,
  createLibraryFolder,
  createLibraryLink,
  renameLibraryItem,
  copyLibraryItem,
  moveLibraryItems,
  setLibraryAccess,
  restoreLibraryVersion,
  trashLibraryItems,
  restoreLibraryItems,
  purgeLibraryItems,
  libraryFolders,
  libraryExportTree,
  libraryAccessOf,
  requestLibraryConfirmation,
  confirmLibraryItem,
  remindLibraryConfirmation,
  endLibraryConfirmation,
  libraryConfirmationAudience,
  addLibraryComment,
  editLibraryComment,
  deleteLibraryComment,
  resolveLibraryComment,
  libraryComments,
  libraryChoices,
  customerLibrary,
  linkLibraryItem,
  openCustomerFolder,
  unlinkLibraryItem,
  LibraryAccessWidens,
  LibraryVersionMoved,
  LIBRARY_MISSING,
  SettingsError,
  removeLibraryFiles,
} from "@niho-finance/db";
import type { CalendarDate } from "@niho-finance/ledger";
import { COMMENT_MAX, QUOTE_CONTEXT, QUOTE_MAX } from "@niho-finance/db/library-comment-rules";
import { getLibraryStorage } from "@niho-finance/storage";
import { z } from "zod";
import { revalidatePath } from "next/cache";
import { toActionError } from "@/lib/action-result";
import { authorizeAction, selfServiceIdentity } from "@/lib/authz";
import { db as database, loadCompanyFeatures } from "@/lib/data";
import type { LibraryResult } from "./types";
import { customerRow } from "./customer-row";

const id = z.string().min(1).max(64);
const ids = z.array(id).min(1);
const parentId = id.nullable();
const name = z.string().trim().min(1).max(400);
const note = z.string().max(4000).nullable();
const url = z.string().url().startsWith("https://");
const revision = z.number().int().nonnegative();
const confirmed = z.boolean();
const access = z
  .object({
    read: z.enum(["all", "office", "people"]),
    edit: z.enum(["readers", "office", "people"]),
    members: z.array(z.object({ userId: id, canEdit: z.boolean() })),
  })
  .nullable();

const createFolderSchema = z.object({ parentId, name });
const createDocSchema = createFolderSchema.extend({
  template: z.enum(["blank", "minutes", "manual", "rule"]),
});
const editSchema = z.object({ id, key: z.string().min(1).max(256) });
const startSchema = editSchema.extend({ takeOver: z.boolean().optional() });
const saveSchema = editSchema.extend({ seq: revision, body: z.unknown() });
const createLinkSchema = z.object({ parentId, name, url });
const renameSchema = z.object({ id, name, note, url: url.nullable(), revision });
const copySchema = z.object({ id });
const moveSchema = z.object({ ids, parentId, confirmed });
const accessSchema = z.object({ ids, access, confirmed });
const restoreVersionSchema = z.object({ id, versionId: id, revision });
const trashSchema = z.object({ ids });
const restoreSchema = z.object({ ids, confirmed });
const purgeSchema = z.object({ ids });
const loadAccessSchema = z.object({ ids });
const itemSchema = z.object({ id });
const commentContent = {
  body: z
    .string()
    .trim()
    .min(1)
    .max(2 * COMMENT_MAX),
  mentions: z.array(id),
};
const commentSchema = z.object({
  itemId: id,
  threadId: id.nullish(),
  ...commentContent,
  anchor: z
    .object({
      quote: z
        .string()
        .min(1)
        .max(2 * QUOTE_MAX),
      before: z.string().max(2 * QUOTE_CONTEXT),
      after: z.string().max(2 * QUOTE_CONTEXT),
    })
    .nullish(),
});
const editCommentSchema = z.object({ id, ...commentContent });
const resolveCommentSchema = z.object({ id, resolved: z.boolean() });
const confirmSchema = z.object({ id, versionId: id.nullable(), seq: revision.nullable() });
const targetSchema = z.union([z.strictObject({ customerId: id }), z.strictObject({ dealId: id })]);
const customerPageSchema = z.object({ target: targetSchema, offset: revision });
const linkSchema = z.object({ itemId: id, target: targetSchema });
const unlinkSchema = z.object({ linkId: id });
const choicesSchema = z.object({ q: z.string().max(100) });
const askSchema = z.object({
  itemId: id,
  revision,
  audience: z.enum(["readers", "selected"]),
  userIds: z.array(id),
  dueOn: z.iso
    .date()
    .transform((value) => value as CalendarDate)
    .nullable(),
});

async function run<T>(
  fn: (
    db: Awaited<ReturnType<typeof database>>,
    user: Awaited<ReturnType<typeof selfServiceIdentity>>,
  ) => Promise<T>,
  refresh = true,
): Promise<LibraryResult<T>> {
  try {
    if (!(await loadCompanyFeatures()).library) throw new SettingsError(LIBRARY_MISSING);
    const data = await fn(await database(), await selfServiceIdentity("library"));

    if (refresh) revalidatePath("/library", "layout");
    return { ok: true, data };
  } catch (error) {
    if (error instanceof LibraryAccessWidens)
      return { ...toActionError(error), widens: error.added.map((p) => p.name) };
    return toActionError(error);
  }
}

export async function createFolderAction(body: z.input<typeof createFolderSchema>) {
  const denied = await authorizeAction("library");
  if (denied) return denied;
  return run(async (db, user) => {
    const input = createFolderSchema.parse(body);
    return createLibraryFolder(db, user, input);
  });
}

export async function createLinkAction(body: z.input<typeof createLinkSchema>) {
  const denied = await authorizeAction("library");
  if (denied) return denied;
  return run(async (db, user) => {
    const input = createLinkSchema.parse(body);
    return createLibraryLink(db, user, input);
  });
}

export async function renameAction(body: z.input<typeof renameSchema>) {
  const denied = await authorizeAction("library");
  if (denied) return denied;
  return run(async (db, user) => {
    const input = renameSchema.parse(body);
    await renameLibraryItem(db, user, input);
    return null;
  });
}

export async function copyAction(body: z.input<typeof copySchema>) {
  const denied = await authorizeAction("library");
  if (denied) return denied;
  return run(async (db, user) => {
    const input = copySchema.parse(body);
    return copyLibraryItem(db, user, input.id);
  });
}

export async function moveAction(body: z.input<typeof moveSchema>) {
  const denied = await authorizeAction("library");
  if (denied) return denied;
  return run(async (db, user) => {
    const input = moveSchema.parse(body);
    await moveLibraryItems(db, user, input);
    return null;
  });
}

export async function accessAction(body: z.input<typeof accessSchema>) {
  const denied = await authorizeAction("library");
  if (denied) return denied;
  return run(async (db, user) => {
    const input = accessSchema.parse(body);
    await setLibraryAccess(db, user, input);
    return null;
  });
}

export async function restoreVersionAction(body: z.input<typeof restoreVersionSchema>) {
  const denied = await authorizeAction("library");
  if (denied) return denied;
  return run(async (db, user) => {
    const input = restoreVersionSchema.parse(body);
    await restoreLibraryVersion(db, user, input.id, input.versionId, input.revision);
    return null;
  });
}

export async function trashAction(body: z.input<typeof trashSchema>) {
  const denied = await authorizeAction("library");
  if (denied) return denied;
  return run(async (db, user) => {
    const input = trashSchema.parse(body);
    await trashLibraryItems(db, user, input.ids);
    return null;
  });
}

export async function restoreAction(body: z.input<typeof restoreSchema>) {
  const denied = await authorizeAction("library");
  if (denied) return denied;
  return run(async (db, user) => {
    const input = restoreSchema.parse(body);
    await restoreLibraryItems(db, user, input.ids, input);
    return null;
  });
}

export async function purgeAction(body: z.input<typeof purgeSchema>) {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  return run(async (db, user) => {
    const input = purgeSchema.parse(body);
    const { keys } = await purgeLibraryItems(db, user, input.ids);
    const storage = getLibraryStorage();
    if (storage) await removeLibraryFiles(db, (key) => storage.remove(key), keys);
    return null;
  });
}

export async function loadDownloadAction(body: { ids: string[] }) {
  const denied = await authorizeAction("library");
  if (denied) return denied;
  return run(async (db, user) => {
    const tree = await libraryExportTree(db, user, ids.parse(body.ids));
    if (!tree) throw new SettingsError(LIBRARY_MISSING);
    const { name, count, bytes, tooLarge, folders } = tree;
    return { name, count, bytes, tooLarge, folders };
  }, false);
}

export async function loadFoldersAction() {
  const denied = await authorizeAction("library");
  if (denied) return denied;
  return run(async (db, user) => {
    return libraryFolders(db, user);
  });
}

export async function loadAccessAction(body: z.input<typeof loadAccessSchema>) {
  const denied = await authorizeAction("library");
  if (denied) return denied;
  return run(async (db, user) => {
    const input = loadAccessSchema.parse(body);
    const data = await libraryAccessOf(db, user, input.ids);
    if (!data) throw new SettingsError(LIBRARY_MISSING);
    return data;
  });
}

export async function createDocAction(body: z.input<typeof createDocSchema>) {
  const denied = await authorizeAction("library");
  if (denied) return denied;
  return run((db, user) => createLibraryDoc(db, user, createDocSchema.parse(body)));
}

export async function createSheetAction(body: z.input<typeof createFolderSchema>) {
  const denied = await authorizeAction("library");
  if (denied) return denied;
  return run((db, user) => createLibrarySheet(db, user, createFolderSchema.parse(body)));
}

export async function startEditAction(body: z.input<typeof startSchema>) {
  const denied = await authorizeAction("library");
  if (denied) return denied;
  return run(async (db, user) => {
    const input = startSchema.parse(body);
    return { ...(await startLibraryEdit(db, user, input.id, input)), actorId: user.id };
  }, false);
}

export async function saveBodyAction(body: z.input<typeof saveSchema>) {
  const denied = await authorizeAction("library");
  if (denied) return denied;
  return run((db, user) => {
    const input = saveSchema.parse(body);
    return saveLibraryBody(db, user, input.id, input);
  }, false);
}

export async function touchEditAction(body: z.input<typeof editSchema>) {
  const denied = await authorizeAction("library");
  if (denied) return denied;
  return run((db, user) => {
    const input = editSchema.parse(body);
    return touchLibraryEdit(db, user, input.id, input);
  }, false);
}

export async function endEditAction(body: z.input<typeof editSchema>) {
  const denied = await authorizeAction("library");
  if (denied) return denied;
  return run(async (db, user) => {
    const input = editSchema.parse(body);
    await endLibraryEdit(db, user, input.id, input);
    return null;
  });
}

export async function commentAction(body: z.input<typeof commentSchema>) {
  const denied = await authorizeAction("library");
  if (denied) return denied;
  return run((db, user) => addLibraryComment(db, user, commentSchema.parse(body)));
}

export async function editCommentAction(body: z.input<typeof editCommentSchema>) {
  const denied = await authorizeAction("library");
  if (denied) return denied;
  return run(async (db, user) => {
    await editLibraryComment(db, user, editCommentSchema.parse(body));
    return null;
  });
}

export async function deleteCommentAction(body: z.input<typeof itemSchema>) {
  const denied = await authorizeAction("library");
  if (denied) return denied;
  return run(async (db, user) => {
    await deleteLibraryComment(db, user, itemSchema.parse(body));
    return null;
  });
}

export async function resolveCommentAction(body: z.input<typeof resolveCommentSchema>) {
  const denied = await authorizeAction("library");
  if (denied) return denied;
  return run(async (db, user) => {
    await resolveLibraryComment(db, user, resolveCommentSchema.parse(body));
    return null;
  });
}

export async function loadCommentsAction(body: z.input<typeof itemSchema>) {
  const denied = await authorizeAction("library");
  if (denied) return denied;
  return run(async (db, user) => {
    const data = await libraryComments(db, user, itemSchema.parse(body).id);
    if (!data) throw new SettingsError(LIBRARY_MISSING);
    return data;
  }, false);
}

export async function loadAudienceAction(body: z.input<typeof itemSchema>) {
  const denied = await authorizeAction("library");
  if (denied) return denied;
  return run(async (db, user) => {
    const input = itemSchema.parse(body);
    const data = await libraryConfirmationAudience(db, user, input.id);
    if (!data) throw new SettingsError(LIBRARY_MISSING);
    return data.people;
  }, false);
}

export async function askConfirmationAction(body: z.input<typeof askSchema>) {
  const denied = await authorizeAction("library");
  if (denied) return denied;
  return run((db, user) => requestLibraryConfirmation(db, user, askSchema.parse(body)));
}

export async function confirmAction(body: z.input<typeof confirmSchema>) {
  const denied = await authorizeAction("library");
  if (denied) return denied;
  return run(async (db, user) => {
    const input = confirmSchema.parse(body);
    try {
      await confirmLibraryItem(db, user, {
        itemId: input.id,
        versionId: input.versionId,
        seq: input.seq,
      });
    } catch (error) {
      if (!(error instanceof LibraryVersionMoved)) throw error;
      throw new SettingsError("内容が新しくなりました。読んでから、もう一度押してください");
    }
    return null;
  });
}

export async function remindConfirmationAction(body: z.input<typeof itemSchema>) {
  const denied = await authorizeAction("library");
  if (denied) return denied;
  return run((db, user) => {
    const input = itemSchema.parse(body);
    return remindLibraryConfirmation(db, user, { itemId: input.id });
  });
}

export async function endConfirmationAction(body: z.input<typeof itemSchema>) {
  const denied = await authorizeAction("library");
  if (denied) return denied;
  return run(async (db, user) => {
    const input = itemSchema.parse(body);
    await endLibraryConfirmation(db, user, { itemId: input.id });
    return null;
  });
}

export async function openFolderAction(body: z.input<typeof targetSchema>) {
  const denied = await authorizeAction("library");
  if (denied) return denied;
  return run((db, user) => openCustomerFolder(db, user, targetSchema.parse(body)));
}

export async function loadCustomerLibraryAction(body: z.input<typeof customerPageSchema>) {
  const denied = await authorizeAction("library");
  if (denied) return denied;
  return run(async (db, user) => {
    const { target, offset } = customerPageSchema.parse(body);
    const list = await customerLibrary(db, user, target, 100, offset);
    if (!list) throw new SettingsError(LIBRARY_MISSING);
    return { rows: list.rows.map((row) => customerRow(row, target)), nextOffset: list.nextOffset };
  }, false);
}

export async function loadChoicesAction(body: z.input<typeof choicesSchema>) {
  const denied = await authorizeAction("library");
  if (denied) return denied;
  return run(async (db, user) => {
    const rows = await libraryChoices(db, user, choicesSchema.parse(body).q);
    if (!rows) throw new SettingsError(LIBRARY_MISSING);
    return rows.map(({ id, kind, name, mime, path }) => ({
      id,
      kind,
      name,
      mime,
      place: path.map((folder) => folder.name).join(" › "),
    }));
  }, false);
}

export async function linkAction(body: z.input<typeof linkSchema>) {
  const denied = await authorizeAction("library");
  if (denied) return denied;
  return run(async (db, user) => {
    await linkLibraryItem(db, user, linkSchema.parse(body));
    return null;
  });
}

export async function unlinkAction(body: z.input<typeof unlinkSchema>) {
  const denied = await authorizeAction("library");
  if (denied) return denied;
  return run(async (db, user) => {
    await unlinkLibraryItem(db, user, unlinkSchema.parse(body));
    return null;
  });
}
