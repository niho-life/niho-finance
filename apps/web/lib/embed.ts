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

export function frameHeaders(path: string, origins: readonly string[]) {
  let decoded: string;
  try {
    decoded = decodeURIComponent(path).replace(/\/+$/, "");
  } catch {
    decoded = "/api";
  }
  // The consent of an AI is never shown in a frame: one click there opens the records.
  if (decoded === "/connect/ai")
    return {
      "Content-Security-Policy": "base-uri 'self'; frame-ancestors 'none'",
      "X-Frame-Options": "DENY",
    };
  const parents = filePath.test(decoded) ? [] : origins;
  return {
    "Content-Security-Policy":
      "base-uri 'self'; frame-ancestors 'self'" + parents.map((origin) => " " + origin).join(""),
    ...(!parents.length && { "X-Frame-Options": "SAMEORIGIN" }),
  };
}
