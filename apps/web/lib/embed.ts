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

/** 画面ではなく、ファイルか JSON を返す経路。足りない経路と余分な画面は試験が見つける。 */
const filePath =
  /(?:^\/api(?:\/|$)|\/(?:pdf|download|file|files|attachments?|evidence|readings|confirmation|filing-export)(?:\/|$)|\/receipt\/[^/]+$|\/(?:terms|filings)\/[^/]+|\/(?:runs\/[^/]+|partners|settlements\/[^/]+|withholding)\/csv$|^\/(?:customers(?:\/hours|\/profit|\/deals\/[^/]+)?|contracts|me\/requests|reports|entries|attendance|leave|closing(?:\/assets(?:\/return)?|\/statements)?|settings\/audit-log|payroll\/(?:annual\/(?:labor\/[^/]+|labor-insurance)|withholding))\/export$)/;

type Policy =
  | { nonce: string; methods: ReturnType<typeof signInMethods>; env: NodeJS.ProcessEnv }
  | "file"
  | "worker"
  | { offline: { script: string; style: string } };

function evidenceSources(env: NodeJS.ProcessEnv) {
  let storage;
  try {
    storage = documentStorageConfig(env);
  } catch {
    // 保管先の設定の誤りは、証憑を扱う画面が伝える。
    return "";
  }
  if (storage.kind === "local") return "";
  return [storage.bucket, storage.stagingBucket]
    .filter((bucket) => bucket && /^[a-z0-9][a-z0-9._-]*[a-z0-9]$/u.test(bucket))
    .map((bucket) => ` https://storage.googleapis.com/${bucket}/`)
    .join("");
}

function directives(policy: Policy) {
  // `default-src`・`object-src`・`sandbox` は、ブラウザの PDF の表示も止める。
  if (policy === "file") return "script-src 'none'; form-action 'none'";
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

function normalized(path: string) {
  try {
    return decodeURIComponent(path).replace(/\/+$/, "");
  } catch {
    return "/api";
  }
}
export function isOwnView(path: string) {
  return normalized(path).startsWith("/own-view/");
}
export function frameHeaders(
  path: string,
  origins: readonly string[],
  policy: Policy,
): Record<string, string> {
  const decoded = normalized(path);
  if (isOwnView(path) && typeof policy === "object" && "nonce" in policy) {
    return {
      "Content-Security-Policy": `sandbox allow-scripts allow-forms; default-src 'none'; script-src 'nonce-${policy.nonce}'; style-src 'unsafe-inline'; img-src data: blob:; form-action 'none'; base-uri 'none'; frame-ancestors 'self'${origins.map((origin) => " " + origin).join("")}`,
      ...(!origins.length && { "X-Frame-Options": "SAMEORIGIN" }),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Cross-Origin-Resource-Policy": "same-origin",
    };
  }
  const file = !decoded.startsWith("/own/") && filePath.test(decoded);
  const parents = file ? [] : origins;
  const allowed = directives(
    file && typeof policy === "object" && "nonce" in policy ? "file" : policy,
  );
  return {
    "Content-Security-Policy":
      `${allowed}; base-uri 'self'; frame-ancestors 'self'` +
      parents.map((origin) => " " + origin).join(""),
    ...(!parents.length && { "X-Frame-Options": "SAMEORIGIN" }),
  };
}
