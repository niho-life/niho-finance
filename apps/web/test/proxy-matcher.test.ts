/// <reference types="vite/client" />
import { readdirSync, readFileSync } from "node:fs";
import * as db from "@niho-finance/db";
import { tryToParsePath } from "next/dist/lib/try-to-parse-path";
import type * as NextServer from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GET as health } from "@/app/api/health/route";
import { GET as logo } from "@/app/branding/logo/route";
import { config } from "@/proxy";

vi.mock("next/server", async (original) => ({
  ...(await original<typeof NextServer>()),
  connection: async () => {},
}));

/*
 * Which paths `proxy.ts` sees (23 §3.3, 10 §1.1). The matcher is compiled with Next's own
 * path-to-regexp step, as `next build` does. The home-screen app's static files are left out; the
 * screens, APIs and 書き出し stay checked.
 */

const matchers = config.matcher.map((source) => {
  // `regexStr` is missing when Next cannot parse the source.
  const { regexStr } = tryToParsePath(source);
  if (regexStr === undefined) throw new Error(`proxy matcher not parsed: ${source}`);
  return new RegExp(regexStr);
});
const checked = (pathname: string) => matchers.some((matcher) => matcher.test(pathname));

const publicFiles = [
  "/app.webmanifest",
  "/offline.html",
  "/sw.js",
  "/icons/apple-touch-icon.png",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon.svg",
  "/icons/maskable-512.png",
];

const app = new URL("../app/", import.meta.url);
const jobs = Object.entries(
  import.meta.glob<{ POST: (request: Request) => Promise<Response> }>("../app/api/jobs/*/route.ts"),
).map(([file, load]) => ({ name: file.split("/")[4]!, load }));

describe("proxy を通らない道", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("除外する接頭辞とファイル名を固定する", () => {
    expect(config.matcher).toEqual([
      "/((?!_next/|api/health|api/jobs/|favicon\\.ico|sw\\.js$|app\\.webmanifest$|offline\\.html$|icons/|branding/logo$).*)",
    ]);
    const outside = readdirSync(app, { recursive: true, encoding: "utf8" })
      .filter((file) => /(?:^|\/)(?:route|page)\.tsx?$/.test(file))
      .map((file) => "/" + file.replace(/\([^/]+\)\//g, "").replace(/\/(route|page)\.tsx?$/, ""))
      .filter((path) => !checked(path));
    const jobPaths = jobs.map(({ name }) => "/api/jobs/" + name);
    expect(outside.sort()).toEqual(["/api/health", "/branding/logo", ...jobPaths].sort());
    expect(jobPaths).toContain("/api/jobs/tick");
  });

  it("静的な応答は確認済みのファイルだけ", () => {
    const dir = new URL("../public/", import.meta.url);
    const files = readdirSync(dir, { recursive: true, encoding: "utf8" }).map((name) => "/" + name);
    expect(files.filter((path) => !checked(path)).sort()).toEqual([...publicFiles].sort());
  });

  it("健康確認は状態だけを返す", async () => {
    vi.stubEnv("NIHO_FINANCE_SERVICE", "web");
    vi.stubEnv("NIHO_FINANCE_IAP_AUDIENCE", "");
    vi.stubEnv("NIHO_FINANCE_GIT_SHA", "");
    vi.spyOn(db, "getPrismaClient").mockReturnValue({
      $queryRaw: () => Promise.resolve([{ secret: "private", amount: 12345 }]),
    } as unknown as db.PrismaClient);
    expect(await (await health()).json()).toEqual({
      ok: true,
      db: true,
      service: "web",
      iap: "not-configured",
    });
  });

  it("ロゴは画像だけを読む", async () => {
    const image = readFileSync(new URL("../public/icons/icon-192.png", import.meta.url));
    const findFirst = vi.fn().mockResolvedValue({
      brandLogo: image.toString("base64"),
      secret: "private",
      amount: 12345,
    });
    vi.spyOn(db, "getPrismaClient").mockReturnValue({
      company: { findFirst },
    } as unknown as db.PrismaClient);
    const response = await logo(new Request("https://example.test/branding/logo"));
    expect(findFirst).toHaveBeenCalledWith({ select: { brandLogo: true } });
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await response.arrayBuffer())).toEqual(image);
  });

  // The first load of a job brings in most of the application.
  const options = { timeout: 30_000 };
  it.each(jobs)("$name はトークンなしと誤ったトークンを断る", options, async ({ name, load }) => {
    vi.stubEnv("NIHO_FINANCE_SERVICE", "jobs");
    vi.stubEnv("NIHO_FINANCE_JOB_AUDIENCE", "https://example.test");
    vi.stubEnv("NIHO_FINANCE_JOB_SERVICE_ACCOUNT", "jobs@example.test");
    vi.stubEnv("NIHO_FINANCE_JOB_TOKEN", "test-token");
    const { POST } = await load();
    for (const headers of [undefined, { authorization: "Bearer wrong" }]) {
      const response = await POST(
        new Request("https://example.test/api/jobs/" + name, { method: "POST", headers }),
      );
      expect(response.status).toBe(401);
      expect(await response.json()).toMatchObject({
        ok: false,
        error: headers ? "認証のトークンの形式が正しくありません" : "認証のトークンがありません",
      });
    }
  });
});

describe("proxy config.matcher", () => {
  it("checks the screens, the APIs and the exports", () => {
    for (const pathname of [
      "/",
      "/documents",
      "/documents/doc_1",
      "/api/documents/prepare",
      "/api/own/visits",
      "/settings/export",
      "/settings/export/download",
      "/reports",
      "/forbidden",
    ]) {
      expect(checked(pathname), pathname).toBe(true);
    }
  });

  it("leaves out the home-screen app's static files", () => {
    for (const pathname of [
      "/branding/logo",
      "/sw.js",
      "/app.webmanifest",
      "/offline.html",
      "/icons/icon-192.png",
      "/icons/apple-touch-icon.png",
    ]) {
      expect(checked(pathname), pathname).toBe(false);
    }
  });

  it("leaves out the build's files, the health check, the jobs and the favicon as before", () => {
    for (const pathname of [
      "/_next/static/chunk.js",
      "/api/health",
      "/api/jobs/run",
      "/favicon.ico",
    ]) {
      expect(checked(pathname), pathname).toBe(false);
    }
  });

  it("does not leave out paths that only start like those files", () => {
    for (const pathname of [
      "/branding/logo/other",
      "/sw.jsx",
      "/offline",
      "/offline.html/more",
      "/app.webmanifest2",
    ]) {
      expect(checked(pathname), pathname).toBe(true);
    }
  });
});
