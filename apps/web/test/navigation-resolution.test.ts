// Requires features: books invoicing expenses attendance payroll
import { describe, expect, it } from "vitest";
import { resolveNavigation } from "@/lib/navigation-routes";

const url = (path: string) => new URL(path, "https://finance.example");

describe("navigation resolution", () => {
  it("preserves the statement document through the redirect and rewrite", () => {
    const { legacyTarget } = resolveNavigation(url("/imports?document=mail-file"), "GET");
    const { internalTarget } = resolveNavigation(legacyTarget!, "GET");
    expect(internalTarget?.pathname).toBe("/imports");
    expect(internalTarget?.searchParams.get("document")).toBe("mail-file");
  });

  it.each([
    "/record?type=expense&date=2026-12-01",
    "/record?type=income",
    "/record?type=transfer",
    "/books?tab=transactions",
    "/books?tab=statements",
    "/books?tab=evidence",
    "/books?tab=reports&report=cash",
    "/closing?tab=deadlines",
  ])("rewrites %s within the router origin", (path) => {
    for (const origin of ["https://finance.example", "http://127.0.0.1:3487"]) {
      const incoming = new URL(path, origin);
      const { legacyTarget, internalTarget } = resolveNavigation(incoming, "GET");
      expect(legacyTarget).toBeNull();
      expect(internalTarget?.origin).toBe(incoming.origin);
      expect(internalTarget?.pathname).not.toBe(incoming.pathname);
    }
  });

  it("redirects old entry URLs once and preserves their parameters", () => {
    const first = resolveNavigation(url("/entries/new?type=expense&date=2026-12-01"), "GET");
    expect(first.legacyTarget?.pathname).toBe("/record");
    expect(first.legacyTarget?.searchParams.get("date")).toBe("2026-12-01");
    expect(first.internalTarget).toBeNull();
    expect(resolveNavigation(first.legacyTarget!, "GET").internalTarget?.pathname).toBe(
      "/entries/new",
    );
  });
});
