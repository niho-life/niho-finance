import { createHash } from "node:crypto";
import { readFileSync, statSync, lstatSync } from "node:fs";
import { resolve } from "node:path";
import { getPrismaClient, type Db } from "@niho-finance/db";
import type { validateManifest, Manifest } from "./contract";

export type Release = { manifest: Manifest; hash: string; path: string };
type State = {
  validate?: typeof validateManifest;
  release?: Release;
  pastPayroll: boolean;
  stamp?: number;
  invalid?: boolean;
  approved?: boolean;
  error?: string;
};
const shared = globalThis as typeof globalThis & { ownState?: State };
const empty: Pick<Manifest, "items" | "pages" | "cards" | "api" | "changes" | "tables"> = {
  api: [],
  pages: [],
  cards: [],
  items: {},
  changes: {},
  tables: {},
};
function file() {
  return resolve(process.env.NIHO_FINANCE_OWN_DIR || ".own/dist", "manifest.json");
}
function load(state: State) {
  state.approved = process.env.NODE_ENV === "development";
  state.error = undefined;
  state.release = undefined;
  state.invalid = false;
  try {
    const stat = statSync(file(), { throwIfNoEntry: false });
    state.stamp = stat?.mtimeMs;
    if (!stat) {
      const dir = resolve(file(), "..");
      if (
        lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink() ||
        (process.env.NODE_ENV === "development" && process.env.NIHO_FINANCE_OWN_DIR)
      ) {
        state.invalid = true;
        const issue = resolve(dir, "error");
        if (statSync(issue, { throwIfNoEntry: false })?.isFile())
          state.error = readFileSync(issue, "utf8").trim();
      }
      return;
    }
    if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error();
    const bytes = readFileSync(file());
    const { manifest } = state.validate!(JSON.parse(bytes.toString()), state.pastPayroll);
    const hash = createHash("sha256").update(bytes).digest("hex");
    const path = process.env.NIHO_FINANCE_OWN_SOCKET;
    if (!path) throw new Error();
    state.release = { manifest, hash, path };
  } catch {
    state.invalid = true;
    console.error("own: 宣言・給与の権限・接続先を確認してください");
  }
}
/** `null` for a version that is not in use. Under `next dev` the version changes with every save. */
export async function ownApproval(db: Db, hash: string) {
  if (process.env.NODE_ENV === "development") return true;
  const row = await db.ownRelease.findFirst({
    where: { active: true, hash },
    select: { approvedAt: true },
  });
  return row ? row.approvedAt !== null : null;
}
export async function initializeOwn() {
  if (shared.ownState) return;
  const state: State = { pastPayroll: false };
  try {
    if (process.env.NODE_ENV === "development" || statSync(file(), { throwIfNoEntry: false }))
      state.validate = (await import("./contract")).validateManifest;
    load(state);
  } catch {
    state.invalid = true;
    console.error("own: 宣言を確認してください");
  }
  if (state.release) {
    // While the database is not up yet this stops the server, and its container starts it again.
    const db = getPrismaClient();
    state.pastPayroll = !!(await db.ownRelease.findFirst({
      where: { payroll: true },
      select: { hash: true },
    }));
    const approved = await ownApproval(db, state.release.hash);
    try {
      if (state.pastPayroll) state.validate!(state.release.manifest, true);
      if (approved === null) throw new Error();
      state.approved = approved;
    } catch {
      state.release = undefined;
      state.validate = undefined;
      state.invalid = true;
      console.error("own: 版の記録と給与の権限を確認してください");
    }
  }
  shared.ownState = state;
}
export function release() {
  const state = shared.ownState;
  if (state?.validate && process.env.NODE_ENV === "development") {
    try {
      const stamp = statSync(file(), { throwIfNoEntry: false })?.mtimeMs;
      if (stamp !== state.stamp) load(state);
    } catch {
      state.release = undefined;
      state.invalid = true;
    }
  }
  return state?.release;
}
/** Why a newer version is not in use, while this one goes on. */
function ownProblem() {
  const dir = process.env.NIHO_FINANCE_OWN_DIR;
  const file = dir && resolve(/* turbopackIgnore: true */ dir, "../problem");
  return file && statSync(file, { throwIfNoEntry: false })?.isFile()
    ? readFileSync(file, "utf8").trim()
    : undefined;
}
export function ownError() {
  return (
    shared.ownState?.error ?? (ownInvalid() ? "会社専用の部分を読み込めませんでした" : ownProblem())
  );
}
export function enableOwn(hash: string) {
  if (shared.ownState?.release?.hash === hash) shared.ownState.approved = true;
}
export async function refreshApproval() {
  const own = release();
  if (!own) return;
  if (process.env.NIHO_FINANCE_OWN_DIR && process.env.NODE_ENV !== "development") {
    const state = shared.ownState!;
    try {
      const stat = statSync(file());
      if (
        !stat.isFile() ||
        stat.size > 1024 * 1024 ||
        createHash("sha256").update(readFileSync(file())).digest("hex") !== own.hash
      )
        throw new Error();
    } catch {
      state.approved = false;
      state.invalid = true;
      state.release = undefined;
      return;
    }
  }
  const approved = await ownApproval(getPrismaClient(), own.hash);
  if (shared.ownState?.release?.hash === own.hash) shared.ownState.approved = approved === true;
}

export function approvedRelease() {
  const own = release();
  return shared.ownState?.approved ? own : undefined;
}
export function ownInvalid() {
  return shared.ownState?.invalid === true;
}
export const declaration = {
  get api() {
    return approvedRelease()?.manifest.api ?? empty.api;
  },
  get pages() {
    return approvedRelease()?.manifest.pages ?? empty.pages;
  },
  get cards() {
    return approvedRelease()?.manifest.cards ?? empty.cards;
  },
  get items() {
    return approvedRelease()?.manifest.items ?? empty.items;
  },
  get changes() {
    return approvedRelease()?.manifest.changes ?? empty.changes;
  },
  get tables() {
    return approvedRelease()?.manifest.tables ?? empty.tables;
  },
};
