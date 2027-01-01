import type { AppEnv } from "../env";

type Environment = Partial<
  Pick<
    AppEnv,
    Extract<
      keyof AppEnv,
      | `NIHO_FINANCE_OIDC_${string}`
      | `NIHO_FINANCE_HANDOFF_${string}`
      | "NIHO_FINANCE_ENV"
      | "NIHO_FINANCE_IAP_AUDIENCE"
      | "NIHO_FINANCE_FIRST_OWNER"
      | "NIHO_FINANCE_APP_URL"
    >
  >
>;

function invalid(): never {
  throw new Error("ログインの設定を確認してください");
}

function webUrl(value: string | undefined) {
  if (!value) invalid();
  const url = URL.parse(value);
  if (
    !url ||
    url.username ||
    url.password ||
    (url.protocol !== "https:" && !(url.protocol === "http:" && url.hostname === "localhost"))
  ) {
    invalid();
  }
  return url;
}

export function signInMethods(env: Environment) {
  const {
    NIHO_FINANCE_IAP_AUDIENCE: audience,
    NIHO_FINANCE_OIDC_ISSUER: issuer,
    NIHO_FINANCE_OIDC_CLIENT_ID: clientId,
    NIHO_FINANCE_OIDC_CLIENT_SECRET: clientSecret,
    NIHO_FINANCE_OIDC_NAME: name,
    NIHO_FINANCE_OIDC_EMAIL_CLAIM: claim,
    NIHO_FINANCE_HANDOFF_SECRET: secret,
    NIHO_FINANCE_HANDOFF_SYSTEM_URL: systemUrl,
    NIHO_FINANCE_FIRST_OWNER: firstOwner,
  } = env;
  const hasOidc = issuer || clientId || clientSecret || name || claim;
  if (audience && (hasOidc || secret || systemUrl || firstOwner)) invalid();
  if (audience) return { kind: "iap" } as const;
  if (!hasOidc && !secret && !systemUrl && !firstOwner) {
    return { kind: env.NIHO_FINANCE_ENV === "prod" ? "disabled" : "local" } as const;
  }
  const app = webUrl(env.NIHO_FINANCE_APP_URL);
  if (app.pathname !== "/" || app.search || app.hash) invalid();
  if (systemUrl && !secret) invalid();
  if (secret && Array.from(secret).length < 32) invalid();
  const handoff = secret ? { secret, systemUrl: systemUrl && webUrl(systemUrl).href } : undefined;
  if (hasOidc && (!issuer || !clientId || !clientSecret)) invalid();
  if (claim && claim !== "email" && claim !== "preferred_username") invalid();
  const oidc =
    issuer && clientId && clientSecret
      ? {
          issuer: webUrl(issuer),
          clientId,
          clientSecret,
          name: name ?? "Google",
          preferredUsername: claim === "preferred_username",
        }
      : undefined;
  if (oidc) {
    const path = oidc.issuer.pathname.toLowerCase();
    if (
      oidc.issuer.protocol !== "https:" ||
      oidc.issuer.search ||
      oidc.issuer.hash ||
      /(?:^|\/)(common|organizations|consumers)(?:\/|$)|%7btenantid%7d/u.test(path)
    )
      invalid();
  }
  return {
    kind: "session",
    origin: app.origin,
    secure: app.protocol === "https:",
    oidc,
    handoff,
    firstOwner: firstOwner?.trim().toLowerCase(),
  } as const;
}

export type SessionConfig = Extract<ReturnType<typeof signInMethods>, { kind: "session" }>;
