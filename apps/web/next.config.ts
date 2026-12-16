import path from "node:path";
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

const nextConfig: NextConfig = {
  // Workspace packages ship TypeScript source.
  transpilePackages: [
    "@niho-finance/db",
    "@niho-finance/importers",
    "@niho-finance/ledger",
    "@niho-finance/payroll",
    "@niho-finance/reader",
    "@niho-finance/reports",
  ],
  // The GCS client (evidence files, lib/storage/gcs.ts) is Node-only and loaded on first use:
  // keep it out of the server bundle and load it from node_modules.
  serverExternalPackages: ["@google-cloud/storage", "@napi-rs/canvas", "pdfjs-dist"],
  poweredByHeader: false,
  // Preserve the router's origin for internal rewrites, including explicit loopback bind addresses.
  skipProxyUrlNormalize: true,
  // `next dev` would otherwise write apps/web/AGENTS.md when it detects an AI agent;
  // agent instructions for this repository live in the root AGENTS.md.
  agentRules: false,
  // Cloud Run image (Dockerfile): `next build` writes a self-contained server to .next/standalone.
  output: "standalone",
  outputFileTracingRoot: repoRoot,
  // PDF fonts are read from disk at run time (lib/pdf/font.ts), which tracing cannot see.
  outputFileTracingIncludes: {
    "/**": ["./lib/pdf/fonts/*.ttf"],
    "/api/documents/**": pdfPreviewFiles,
    "/api/jobs/read-document": pdfPreviewFiles,
    "/api/jobs/tick": ["../../ops/job-schedules.tsv"],
    "/documents/**": pdfPreviewFiles,
  },
  experimental: {
    // A CSV file of up to 10 MB and the form around it reach the Server Actions (12-imports §1.2).
    serverActions: { bodySizeLimit: "11mb" },
    // Cloud Run starts an instance for the request that waits (min-instances 0): loading every page
    // in the background at the start held up that request's network and database (#82). Each page
    // loads when it is first opened instead.
    preloadEntriesOnStart: false,
  },
};

export default nextConfig;
