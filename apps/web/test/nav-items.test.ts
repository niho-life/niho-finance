import { describe, expect, it } from "vitest";
import {
  BOTTOM_TAB_ITEMS,
  isActivePath,
  isMorePath,
  MORE_GROUPS,
  MORE_SETTINGS_ITEM,
  NAV_GROUPS,
  SETTINGS_NAV_ITEM,
} from "@/components/app-shell/nav-items";

/* These tests cover the current route behavior; design docs may describe a later navigation. */

describe("navigation", () => {
  it("keeps desktop destinations unique", () => {
    const items = [...NAV_GROUPS.flatMap((group) => group.items), SETTINGS_NAV_ITEM];
    const hrefs = items.map((item) => item.href);
    expect(new Set(hrefs).size).toBe(hrefs.length);
  });

  it("gives every その他 row a summary", () => {
    for (const item of [...MORE_GROUPS.flatMap((group) => group.items), MORE_SETTINGS_ITEM]) {
      expect(item.summary, item.label).not.toBe("");
    }
  });

  it("reaches every section on phones: a bottom tab or a row of その他", () => {
    const tabs = BOTTOM_TAB_ITEMS.map((item) => item.href);
    const more = [...MORE_GROUPS.flatMap((group) => group.items), MORE_SETTINGS_ITEM].map(
      (item) => item.href,
    );
    for (const item of [...NAV_GROUPS.flatMap((group) => group.items), SETTINGS_NAV_ITEM]) {
      expect(tabs.includes(item.href) || more.includes(item.href), item.label).toBe(true);
    }
  });

  it("makes その他 the current tab on its sections, /more and /search", () => {
    for (const pathname of [
      "/more",
      "/search",
      "/documents",
      "/documents/doc-1",
      "/imports",
      "/closing",
      "/settings/export",
    ]) {
      expect(isMorePath(pathname), pathname).toBe(true);
    }
    for (const pathname of ["/", "/statements", "/reports/trial-balance"]) {
      expect(isMorePath(pathname), pathname).toBe(false);
    }
  });

  it("isActivePath: / only on itself, the others on their subpaths", () => {
    expect(isActivePath("/", "/")).toBe(true);
    expect(isActivePath("/entries", "/")).toBe(false);
    expect(isActivePath("/entries", "/entries")).toBe(true);
    expect(isActivePath("/entries/new", "/entries")).toBe(true);
    expect(isActivePath("/entries-old", "/entries")).toBe(false);
  });
});
