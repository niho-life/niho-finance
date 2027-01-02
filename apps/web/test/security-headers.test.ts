import { tryToParsePath } from "next/dist/lib/try-to-parse-path";
import { checkEmbedOrigins, embedOrigins, frameHeaders, isOwnView } from "../lib/embed";
import { resolveNavigation } from "../lib/navigation-routes";
import { readdirSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import nextConfig from "../next.config";
import { signInMethods } from "../lib/sign-in/config";

const page = {
  nonce: "test",
  methods: signInMethods({}),
  env: { NODE_ENV: "production" as const },
};

describe("security headers", () => {
  it("cover every path", async () => {
    const rules = await nextConfig.headers?.();
    expect(rules).toHaveLength(4);
    expect(rules?.[0]?.source).toBe("/:path*");
    expect(
      Object.fromEntries(
        rules
          ?.slice(0, 2)
          .flatMap((rule) => rule.headers)
          .map(({ key, value }) => [key, value]) ?? [],
      ),
    ).toEqual({
      // The screens show their own PDFs in an iframe: `self`, not `none`.
      "Content-Security-Policy":
        "script-src 'none'; form-action 'none'; base-uri 'self'; frame-ancestors 'self'",
      "X-Frame-Options": "SAMEORIGIN",
      "X-Content-Type-Options": "nosniff",
      // `no-referrer` would send `Origin: null`, which Server Actions refuse.
      "Referrer-Policy": "same-origin",
      "Permissions-Policy": "camera=(), geolocation=(), microphone=()",
      "Strict-Transport-Security": "max-age=31536000",
    });
  });
  it("専用の画面の道と枠の nonce を正規化して判定する", () => {
    for (const path of ["/own/pdf", "/own/files", "/own/pdf/", "/own/%70df"])
      expect(frameHeaders(path, [], page)).toEqual(frameHeaders("/", [], page));
    const path = "/own-view/" + "a".repeat(64) + "/";
    expect(isOwnView(path)).toBe(true);
    expect(frameHeaders(path, [], page)["Content-Security-Policy"]).toContain("nonce-test");
  });
  it("専用の枠は単独で開いても同じ制限を使う", () => {
    expect(frameHeaders("/own-view/id", [], page)).toEqual({
      "Content-Security-Policy":
        "sandbox allow-scripts allow-forms; default-src 'none'; script-src 'nonce-test'; style-src 'unsafe-inline'; img-src data: blob:; form-action 'none'; base-uri 'none'; frame-ancestors 'self'",
      "X-Frame-Options": "SAMEORIGIN",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Cross-Origin-Resource-Policy": "same-origin",
    });
    const embedded = frameHeaders("/own-view/id", ["https://example.test"], page);
    expect(embedded["Content-Security-Policy"]).toContain(
      "frame-ancestors 'self' https://example.test",
    );
    expect(embedded["X-Frame-Options"]).toBeUndefined();
  });
  it("画面の読み込み先と送信先を限定する", () => {
    for (const methods of [
      signInMethods({}),
      signInMethods({ NIHO_FINANCE_IAP_AUDIENCE: "audience" }),
      signInMethods({
        NIHO_FINANCE_APP_URL: "https://example.test",
        NIHO_FINANCE_OIDC_ISSUER: "https://issuer.example.test",
        NIHO_FINANCE_OIDC_CLIENT_ID: "client",
        NIHO_FINANCE_OIDC_CLIENT_SECRET: "secret",
      }),
    ]) {
      expect(frameHeaders("/", [], { ...page, methods })["Content-Security-Policy"]).toBe(
        "default-src 'self'; script-src 'self' 'nonce-test' 'strict-dynamic'; style-src 'self' 'unsafe-inline'; " +
          "img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; frame-src 'self' blob:; " +
          "worker-src 'self'; object-src 'none'; form-action 'self'; base-uri 'self'; frame-ancestors 'self'",
      );
    }
    const methods = signInMethods({
      NIHO_FINANCE_ACCESS_TEAM: "example-team",
      NIHO_FINANCE_ACCESS_AUDIENCE: "a".repeat(64),
      NIHO_FINANCE_APP_URL: "https://example.test",
      NIHO_FINANCE_FIRST_OWNER: "owner@example.test",
    });
    expect(frameHeaders("/", [], { ...page, methods })["Content-Security-Policy"]).toContain(
      "form-action 'self' https://example-team.cloudflareaccess.com;",
    );
  });
  it("署名 URL は本保管と仮置きのバケットだけを許す", () => {
    const env = {
      ...page.env,
      NIHO_FINANCE_DOCUMENTS_BUCKET: "example-docs",
      NIHO_FINANCE_EVIDENCE_STAGING_BUCKET: "example-staging",
    };
    const policy = frameHeaders("/", [], { ...page, env })["Content-Security-Policy"]!;
    const sources =
      " https://storage.googleapis.com/example-docs/ https://storage.googleapis.com/example-staging/";
    for (const directive of [
      "img-src 'self' data: blob:",
      "connect-src 'self'",
      "frame-src 'self' blob:",
    ])
      expect(policy).toContain(directive + sources + ";");
    expect(
      frameHeaders("/", [], { ...page, env: { ...env, NIHO_FINANCE_STORAGE: "local" } })[
        "Content-Security-Policy"
      ],
    ).not.toContain("googleapis.com");
    for (const wrong of [
      { ...env, NIHO_FINANCE_DOCUMENTS_BUCKET: "example; script-src *" },
      { ...env, NIHO_FINANCE_DOCUMENTS_BUCKET: "", NIHO_FINANCE_STORAGE: "gcs" },
    ]) {
      const refused = frameHeaders("/", [], { ...page, env: wrong })["Content-Security-Policy"];
      expect(refused).not.toContain("example-docs");
      expect(refused).not.toContain("script-src *");
    }
  });
  it("画面には画面の、ファイルや JSON を返す経路にはファイルの CSP を付ける", () => {
    const app = new URL("../app/", import.meta.url);
    const files = readdirSync(app, { recursive: true, encoding: "utf8" });
    const count = { page: 0, route: 0 };
    for (const file of files) {
      const kind = /(?:^|\/)(page|route)\.tsx?$/.exec(file)?.[1] as "page" | "route" | undefined;
      if (!kind) continue;
      const path = ("/" + file)
        .replace(/\/[^/]+$/, "")
        .replace(/\/\([^)]+\)/g, "")
        .replace(/\[[^\]]+\]/g, "id");
      // ログインの経路は転送だけを返す。ロゴは next.config.ts が付ける。
      if (kind === "route" && /^\/(?:sign-(?:in|out)|branding)(?:\/|$)/.test(path)) continue;
      const policy = frameHeaders(path, [], page)["Content-Security-Policy"]!;
      expect(policy.includes("'nonce-test'"), `${kind} ${path}`).toBe(
        kind === "page" || path === "/own-view/id",
      );
      count[kind]++;
    }
    // Feature builds contain only their selected routes.
    expect(count.page).toBeGreaterThan(0);
    expect(count.route).toBeGreaterThan(0);
  });
  it("ファイルではプログラムを動かさず、別の画面を出す道には画面の CSP を付ける", () => {
    const policy = "script-src 'none'; form-action 'none'; base-uri 'self'; frame-ancestors 'self'";
    for (const path of ["/invoices/id/pdf", "/payroll/runs/id/csv", "/%E0%A4%A"])
      expect(frameHeaders(path, [], page)["Content-Security-Policy"]).toBe(policy);
    expect(frameHeaders("/forbidden", [], page)["Content-Security-Policy"]).toContain(
      "'nonce-test'",
    );
    for (const path of ["/sales/invoices/id/pdf", "/payroll/bonuses/id/payslips/employee/pdf"]) {
      const { internalTarget } = resolveNavigation(new URL(path, "https://example.invalid"), "GET");
      expect(internalTarget).not.toBeNull();
      expect(frameHeaders(internalTarget!.pathname, [], page)["Content-Security-Policy"]).toBe(
        policy,
      );
    }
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
      const headers = frameHeaders(path, origins, page);
      expect(headers["Content-Security-Policy"]).toContain(
        "base-uri 'self'; frame-ancestors 'self' " + origins.join(" "),
      );
      expect(headers["X-Frame-Options"]).toBeUndefined();
      expect(frameHeaders(path, [], page)).toMatchObject({ "X-Frame-Options": "SAMEORIGIN" });
    }
    for (const path of [
      "/api/jobs/tick",
      "/api/documents/id/file",
      "/me/payslips/id/pdf",
      "/me/expenses/id/receipt/doc",
      "/settings/export/download",
      "/payroll/runs/id/csv",
    ])
      expect(frameHeaders(path, origins, page)).toEqual(frameHeaders(path, [], page));
  });
  it("proxy の対象外にも制限がある", async () => {
    const rules = await nextConfig.headers?.();
    const patterns = rules!
      .slice(1)
      .map((rule) => new RegExp(tryToParsePath(rule.source).regexStr!));
    const check = (path: string) => patterns.filter((pattern) => pattern.test(path)).length;
    for (const path of [
      "/branding/logo",
      "/api/jobs/tick",
      "/api/health",
      "/icons/icon.svg",
      "/sw.js",
      "/offline.html",
      "/app.webmanifest",
      "/_next/static/app.js",
    ])
      expect(check(path), path).toBe(1);
    expect(check("/sign-in")).toBe(0);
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
