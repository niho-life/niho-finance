"use server";

import {
  dismissDocumentSplit,
  getDocumentSplitContext,
  getPrismaClient,
  registerDocumentSplit,
  SettingsError,
} from "@niho-finance/db";
import { documentSplitSchema } from "@niho-finance/reader";
import { revalidatePath } from "next/cache";
import { attempt, parseId } from "@/lib/action-result";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";
import { splitDocumentBytes } from "@/lib/documents/split";
import { logEvent } from "@/lib/log";
import { scheduleAutomaticReading } from "@/lib/reader/automatic";
import { getDocumentStorage, StoredFileExistsError } from "@niho-finance/storage";

export async function splitDocumentAction(id: string, values: unknown) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  const result = await attempt(async () => {
    const db = getPrismaClient();
    const root = await getDocumentSplitContext(db, parseId(id));
    if (!root || (!root.canSplit && !root.splitChildren.length)) {
      throw new SettingsError("この証憑は分割できません。状態を確認してください");
    }
    const split = documentSplitSchema.parse(values);
    const storage = getDocumentStorage();
    const source = await storage.read(root.storageKey);
    const parts = await splitDocumentBytes(source, root.mime, split);
    const descriptors = [];
    const name = (root.originalName?.replace(/\.[^.]+$/u, "") || "証憑").slice(0, 120);
    for (const [index, part] of parts.entries()) {
      const storageKey = `documents/split/${root.id}/${root.splitGeneration}/${part.sha256}.${part.extension}`;
      try {
        await storage.write(storageKey, part.bytes, part.mime);
      } catch (error) {
        if (!(error instanceof StoredFileExistsError)) throw error;
      }
      descriptors.push({
        storageKey,
        sha256: part.sha256,
        byteSize: part.bytes.byteLength,
        mime: part.mime,
        originalName: `${name}（${String(index + 1).padStart(2, "0")}）.${part.extension}`,
        source: root.source,
        kind: root.kind,
      });
    }
    const children = await registerDocumentSplit(db, root.id, descriptors, split, {
      actor: await actor(),
    });
    const results = await Promise.allSettled(
      children.map((child) => scheduleAutomaticReading(child.id, parts[0]!.mime)),
    );
    if (results.some((result) => result.status === "rejected")) {
      logEvent("WARNING", "document.split_reading_queue_failed", { documentId: root.id });
    }
    return { count: children.length };
  });
  if (result.ok) revalidatePath("/", "layout");
  return result;
}

export async function dismissDocumentSplitAction(id: string) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  const result = await attempt(async () =>
    dismissDocumentSplit(getPrismaClient(), parseId(id), { actor: await actor() }),
  );
  if (result.ok) revalidatePath("/", "layout");
  return result;
}
