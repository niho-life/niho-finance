import { documentStorageConfig } from "@niho-finance/storage/config";
import type { signInMethods } from "./sign-in/config";

type Environment = {
  NIHO_FINANCE_EMBED_ORIGINS?: string | undefined;
  NIHO_FINANCE_APP_URL?: string | undefined;
};

export function embedOrigins(env: Environment) {
  const origins = env.NIHO_FINANCE_EMBED_ORIGINS?.trim().split(/\s+/).filter(Boolean) ?? [];
  for (const origin of origins) {
    const url = URL.parse(origin);
    if (
      !url ||
      origin !== url.origin ||
      origin.includes("*") ||
      !(url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "localhost"))
    ) {
      throw new Error("NIHO_FINANCE_EMBED_ORIGINS の設定を確認してください");
    }
  }
  return [...new Set(origins)];
}

export function checkEmbedOrigins(env: Environment) {
  const origins = embedOrigins(env);
  const host = URL.parse(env.NIHO_FINANCE_APP_URL ?? "")?.hostname;
  const suffix = (name: string) => name.split(".").slice(-2).join(".");
  if (
    host &&
    origins.some((origin) => {
      const parent = new URL(origin).hostname;
      return parent !== host && (host.split(".").length < 2 || suffix(parent) !== suffix(host));
    })
  ) {
    console.warn(
      "NIHO_FINANCE_EMBED_ORIGINS と NIHO_FINANCE_APP_URL のドメインを確認してください。別ドメインからはリンクで開いてください",
    );
  }
}

const filePath =
  /(?:^\/api(?:\/|$)|\/(?:pdf|download|file|files|attachments?|evidence|readings|confirmation|filing-export)(?:\/|$)|\/me\/expenses\/[^/]+\/receipt\/|\/(?:terms|filings)\/[^/]+|\/(?:runs\/[^/]+|partners)\/csv$|^\/(?:reports|entries|attendance|leave|closing(?:\/assets(?:\/return)?|\/statements)?|settings\/audit-log|payroll\/(?:annual\/labor\/[^/]+|withholding))\/export$)/;

const pdfPath =
  /(?:\/pdf$|^\/me\/(?:expenses\/[^/]+\/receipt\/[^/]+|payment-requests\/[^/]+\/evidence|year-end\/[^/]+\/files\/[^/]+)$|^\/payroll\/(?:year-end\/[^/]+\/[^/]+\/files\/[^/]+|employees\/onboarding\/filings\/[^/]+\/[^/]+)$)/;
const downloadPath =
  /(?:^\/api(?:\/|$)|\/(?:download|attachments?|file|readings|confirmation|filing-export)$|\/(?:attachments|filings|terms)\/[^/]+(?:\/[^/]+)?$|\/(?:runs\/[^/]+|partners|settlements\/[^/]+|withholding|filings)\/csv$|^\/(?:customers(?:\/hours|\/profit|\/deals\/[^/]+)?|me\/requests|reports|entries|attendance|leave|closing(?:\/assets(?:\/return)?|\/statements)?|settings\/audit-log|payroll\/annual\/(?:labor\/[^/]+|labor-insurance))\/export$)/;

type Policy =
  | { nonce: string; methods: ReturnType<typeof signInMethods>; env: NodeJS.ProcessEnv }
  | "route"
  | "pdf"
  | "file"
  | "worker"
  | { offline: { script: string; style: string } };

function evidenceSources(env: NodeJS.ProcessEnv) {
  const storage = documentStorageConfig(env);
  if (storage.kind === "local") return "";
  return [storage.bucket, storage.stagingBucket]
    .filter((bucket): bucket is string => Boolean(bucket))
    .map((bucket) => {
      if (!/^[a-z0-9][a-z0-9._-]*[a-z0-9]$/u.test(bucket)) throw new Error("Invalid bucket");
      return " https://storage.googleapis.com/" + bucket + "/";
    })
    .join("");
}

function directives(policy: Exclude<Policy, "route">) {
  if (policy === "pdf") {
    // Chrome の PDF 表示にはブラウザ内蔵のプラグインが要る。
    return "script-src 'none'; form-action 'none'";
  }
  if (policy === "file") return "default-src 'none'; sandbox";
  if (policy === "worker") return "default-src 'none'; connect-src 'self'";
  if ("offline" in policy)
    return `default-src 'none'; script-src '${policy.offline.script}'; style-src '${policy.offline.style}'`;

  const { nonce, methods, env } = policy;
  const evidence = evidenceSources(env);
  const dev = env.NODE_ENV === "development";
  const access = methods.kind === "access" ? ` https://${methods.team}.cloudflareaccess.com` : "";
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:" + evidence,
    "font-src 'self'",
    "connect-src 'self'" + evidence + (dev ? " ws:" : ""),
    "frame-src 'self' blob:" + evidence,
    "worker-src 'self'",
    "object-src 'none'",
    "form-action 'self'" + access,
  ].join("; ");
}

export function frameHeaders(
  path: string,
  origins: readonly string[],
  policy: Policy,
  rewritten = false,
) {
  let decoded: string;
  try {
    decoded = decodeURIComponent(path).replace(/\/+$/, "");
  } catch {
    decoded = "/api";
  }
  if (!rewritten && typeof policy === "object" && "nonce" in policy) {
    if (pdfPath.test(decoded)) policy = "pdf";
    else if (downloadPath.test(decoded)) policy = "file";
  }
  const parents = filePath.test(decoded) ? [] : origins;
  const ancestors = ["'self'", ...parents].join(" ");
  const headers: Record<string, string> = {};
  if (!parents.length) headers["X-Frame-Options"] = "SAMEORIGIN";
  if (policy !== "route")
    headers["Content-Security-Policy"] =
      `${directives(policy)}; base-uri 'self'; frame-ancestors ${ancestors}`;
  return headers;
}
