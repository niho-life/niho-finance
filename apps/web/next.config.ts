import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { frameHeaders } from "./lib/embed";
import type { NextConfig } from "next";

// The monorepo root: workspace packages are traced into the standalone output from here.
const repoRoot = path.join(typeof __dirname === "string" ? __dirname : process.cwd(), "../../");

const pdfPreviewFiles = [
  "../../node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs",
  "../../node_modules/pdfjs-dist/cmaps/*",
  "../../node_modules/pdfjs-dist/standard_fonts/*",
  "../../node_modules/pdfjs-dist/wasm/*",
  "../../node_modules/@napi-rs/canvas-*/**/*",
];

/*
 * Every response (docs/ops/security-review.md §3). `self`, not `none`: the screens show their own
 * PDFs in an iframe. `same-origin` keeps `Origin` on Server Actions and sends no URL to other sites.
 */
const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "same-origin" },
  { key: "Permissions-Policy", value: "camera=(), geolocation=(), microphone=()" },
  { key: "Strict-Transport-Security", value: "max-age=31536000" },
];

const offline = readFileSync(path.join(repoRoot, "apps/web/public/offline.html"), "utf8");
function offlineHash(tag: "script" | "style") {
  const content = offline.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`))?.[1];
  if (!content) throw new Error(`offline.html: ${tag}`);
  return "sha256-" + createHash("sha256").update(content.replace(/\r\n?/g, "\n")).digest("base64");
}

function staticHeaders(source: string, policy: Parameters<typeof frameHeaders>[2]) {
  return {
    source,
    headers: Object.entries(frameHeaders("/api", [], policy)).map(([key, value]) => ({
      key,
      value,
    })),
  };
}

const { version } = JSON.parse(readFileSync(path.join(repoRoot, "package.json"), "utf8")) as {
  version: string;
};

const nextConfig: NextConfig = {
  env: { NIHO_FINANCE_VERSION: version },
  logging: { incomingRequests: { ignore: [/^\/sign-in(?:\/|\?|$)/u] } },
  headers: () =>
    Promise.resolve([
      { source: "/:path*", headers: securityHeaders },
      staticHeaders(
        "/((?:_next/.*|api/health.*|api/jobs/.*|favicon\\.ico.*|app\\.webmanifest|icons/.*|branding/logo))",
        "file",
      ),
      staticHeaders("/sw.js", "worker"),
      staticHeaders("/offline.html", {
        offline: { script: offlineHash("script"), style: offlineHash("style") },
      }),
    ]),
  // Workspace packages ship TypeScript source.
  transpilePackages: [
    "@niho-finance/api",
    "@niho-finance/storage",
    "@niho-finance/db",
    "@niho-finance/importers",
    "@niho-finance/ledger",
    "@niho-finance/payroll",
    "@niho-finance/reader",
    "@niho-finance/reports",
  ],
  // The GCS client (evidence files, packages/storage/src/gcs.ts) is Node-only and loaded on first use:
  // keep it out of the server bundle and load it from node_modules.
  // Both OIDC routes must use the same openid-client instance for its configuration WeakMap.
  serverExternalPackages: [
    "@google-cloud/storage",
    "@napi-rs/canvas",
    "openid-client",
    "pdfjs-dist",
  ],
  poweredByHeader: false,
  // Every picture is shown as stored, so the optimizer (`/_next/image`) is not served.
  images: { unoptimized: true },
  // Preserve the router's origin for internal rewrites, including explicit loopback bind addresses.
  skipProxyUrlNormalize: true,
  // `next dev` would otherwise write apps/web/AGENTS.md when it detects an AI agent;
  // agent instructions for this repository live in the root AGENTS.md.
  agentRules: false,
  // Cloud Run image (Dockerfile): `next build` writes a self-contained server to .next/standalone.
  output: "standalone",
  outputFileTracingRoot: repoRoot,
  outputFileTracingExcludes: { "/**": [".own/dist/**", "own/server.ts", ".own/source/server.ts"] },
  // PDF fonts are read from disk at run time (lib/pdf/font.ts), which tracing cannot see.
  outputFileTracingIncludes: {
    "/**": ["./lib/pdf/fonts/*.ttf"],
    "/api/documents/**": pdfPreviewFiles,
    "/api/jobs/read-document": pdfPreviewFiles,
    // Certificates that come back by mail are read with pdfjs (13-documents §4.3).
    "/api/jobs/evidence-mail": pdfPreviewFiles,
    "/api/jobs/tick": ["../../ops/job-schedules.tsv", ...pdfPreviewFiles],
    "/documents/**": pdfPreviewFiles,
  },
  experimental: {
    // The self-hosted release is read-only. ISR can also write under .next/server.
    ...(process.env.NIHO_FINANCE_READ_ONLY === "1" && { isrFlushToDisk: false }),
    // A CSV file of up to 10 MB and the form around it reach the Server Actions (12-imports §1.2).
    serverActions: { bodySizeLimit: "11mb" },
    // Cloud Run starts an instance for the request that waits (min-instances 0): loading every page
    // in the background at the start held up that request's network and database (#82). Each page
    // loads when it is first opened instead.
    preloadEntriesOnStart: false,
  },
};

export default nextConfig;
