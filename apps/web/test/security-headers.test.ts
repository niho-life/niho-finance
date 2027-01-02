import { tryToParsePath } from "next/dist/lib/try-to-parse-path";
import { checkEmbedOrigins, embedOrigins, frameHeaders } from "../lib/embed";
import { describe, expect, it, vi } from "vitest";
import nextConfig from "../next.config";

describe("security headers", () => {
  it("cover every path", async () => {
    const rules = await nextConfig.headers?.();
    expect(rules).toHaveLength(2);
    expect(rules?.[0]?.source).toBe("/:path*");
    expect(
      Object.fromEntries(
        rules?.flatMap((rule) => rule.headers).map(({ key, value }) => [key, value]) ?? [],
      ),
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

describe("埋め込み", () => {
  const origins = embedOrigins({
    NIHO_FINANCE_EMBED_ORIGINS: " https://portal.example.co.jp  \n http://localhost:3000 ",
  });
  it("親の origin だけを許す", () => {
    expect(origins).toEqual(["https://portal.example.co.jp", "http://localhost:3000"]);
    for (const value of [
      "*",
      "https://*.example.test",
      "https://portal.example.test/",
      "https://portal.example.test/path",
      "https://user@example.test",
      "https://example.test?x",
      "http://example.test",
      "https://example.test#x",
    ])
      expect(() => embedOrigins({ NIHO_FINANCE_EMBED_ORIGINS: value })).toThrow();
  });
  it("画面と引き継ぎにだけ親を追加する", () => {
    for (const path of [
      "/",
      "/sign-in",
      "/sign-in/handoff",
      "/forbidden",
      "/imports/csv",
      "/settings/export",
      "/me/payslips/terms",
      "/me",
    ]) {
      expect(frameHeaders(path, origins)).toEqual({
        "Content-Security-Policy": "base-uri 'self'; frame-ancestors 'self' " + origins.join(" "),
      });
      expect(frameHeaders(path, [])).toMatchObject({ "X-Frame-Options": "SAMEORIGIN" });
    }
    for (const path of [
      "/api/jobs/tick",
      "/api/documents/id/file",
      "/me/payslips/id/pdf",
      "/me/expenses/id/receipt/doc",
      "/settings/export/download",
      "/payroll/runs/id/csv",
    ])
      expect(frameHeaders(path, origins)).toEqual(frameHeaders(path, []));
  });
  it("AI の許可の画面は、どの枠にも出さない", () => {
    for (const path of ["/connect/ai", "/connect/ai/", "/connect/%61i"])
      expect(frameHeaders(path, origins)).toEqual({
        "Content-Security-Policy": "base-uri 'self'; frame-ancestors 'none'",
        "X-Frame-Options": "DENY",
      });
  });
  it("proxy の対象外にも制限がある", async () => {
    const rules = await nextConfig.headers?.();
    const pattern = tryToParsePath(rules![1]!.source).regexStr;
    expect(pattern).toBeDefined();
    const check = new RegExp(pattern!);
    for (const path of [
      "/branding/logo",
      "/api/jobs/tick",
      "/api/health",
      "/icons/icon.svg",
      "/sw.js",
      "/_next/static/app.js",
    ])
      expect(check.test(path), path).toBe(true);
    expect(check.test("/sign-in")).toBe(false);
  });
  it("別ドメインでは起動を止めず一度だけ警告する", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const env = {
      NIHO_FINANCE_APP_URL: "https://kintai.example.co.jp",
      NIHO_FINANCE_EMBED_ORIGINS: "https://portal.example.co.jp",
    };
    checkEmbedOrigins(env);
    expect(warn).not.toHaveBeenCalled();
    checkEmbedOrigins({
      ...env,
      NIHO_FINANCE_EMBED_ORIGINS: "https://portal.example.test https://other.example.test",
    });
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});
