import { describe, expect, it } from "vitest";
import { resolveNavigation } from "@/lib/navigation-routes";

const url = (path: string) => new URL(path, "https://finance.example");

describe("navigation resolution", () => {
  it.each([
    "/record?type=expense&date=2026-12-01",
    "/record?type=income",
    "/record?type=transfer",
    "/books?tab=transactions",
    "/books?tab=statements",
    "/books?tab=evidence",
    "/books?tab=reports&report=cash",
    "/closing?tab=deadlines",
  ])("serves the internal destination of %s without redirecting back", (path) => {
    const first = resolveNavigation(url(path), "GET", null);
    expect(first.legacyTarget).toBeNull();
    expect(first.internalTarget).not.toBeNull();
    const destination = first.internalTarget!;
    expect(resolveNavigation(destination, "GET", destination.pathname)).toEqual({
      legacyTarget: null,
      internalTarget: null,
    });
  });

  it("redirects old entry URLs once and preserves their parameters", () => {
    const first = resolveNavigation(url("/entries/new?type=expense&date=2026-12-01"), "GET", null);
    expect(first.legacyTarget?.pathname).toBe("/record");
    expect(first.legacyTarget?.searchParams.get("date")).toBe("2026-12-01");
    expect(first.internalTarget).toBeNull();
    expect(resolveNavigation(first.legacyTarget!, "GET", null).internalTarget?.pathname).toBe(
      "/entries/new",
    );
  });
});
