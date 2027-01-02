import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { getPrismaClient } from "@niho-finance/db";
import type { validateManifest, Manifest } from "./contract";

export type Release = { manifest: Manifest; hash: string; path: string };
type State = {
  validate?: typeof validateManifest;
  release?: Release;
  pastPayroll: boolean;
  stamp?: number;
  invalid?: boolean;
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
  state.release = undefined;
  state.invalid = false;
  try {
    const stat = statSync(file(), { throwIfNoEntry: false });
    state.stamp = stat?.mtimeMs;
    if (!stat) return;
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
export async function initializeOwn() {
  if (shared.ownState) return;
  const state: State = { pastPayroll: false };
  try {
    if (statSync(file(), { throwIfNoEntry: false }))
      state.validate = (await import("./contract")).validateManifest;
    load(state);
  } catch {
    state.invalid = true;
    console.error("own: 宣言を確認してください");
  }
  if (state.release) {
    try {
      const db = getPrismaClient();
      state.pastPayroll = !!(await db.ownRelease.findFirst({
        where: { payroll: true },
        select: { hash: true },
      }));
      if (state.pastPayroll) state.validate!(state.release.manifest, true);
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
export function ownInvalid() {
  return shared.ownState?.invalid === true;
}
export const declaration = {
  get api() {
    return release()?.manifest.api ?? empty.api;
  },
  get pages() {
    return release()?.manifest.pages ?? empty.pages;
  },
  get cards() {
    return release()?.manifest.cards ?? empty.cards;
  },
  get items() {
    return release()?.manifest.items ?? empty.items;
  },
  get changes() {
    return release()?.manifest.changes ?? empty.changes;
  },
  get tables() {
    return release()?.manifest.tables ?? empty.tables;
  },
};
