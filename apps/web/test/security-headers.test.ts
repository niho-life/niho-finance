import { describe, expect, it } from "vitest";
import nextConfig from "../next.config";

describe("security headers", () => {
  it("cover every path", async () => {
    const rules = await nextConfig.headers?.();
    expect(rules).toHaveLength(1);
    expect(rules?.[0]?.source).toBe("/:path*");
    expect(
      Object.fromEntries(rules?.[0]?.headers.map(({ key, value }) => [key, value]) ?? []),
    ).toEqual({
      // The screens show their own PDFs in an iframe: `self`, not `none`.
      "Content-Security-Policy": "base-uri 'self'; frame-ancestors 'self'",
      "X-Frame-Options": "SAMEORIGIN",
      "X-Content-Type-Options": "nosniff",
      // `no-referrer` would send `Origin: null`, which Server Actions refuse.
      "Referrer-Policy": "same-origin",
      "Permissions-Policy": "camera=(), geolocation=(), microphone=()",
      "Strict-Transport-Security": "max-age=31536000",
    });
  });
});
