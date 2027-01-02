import { validAccessAudience, validAccessTeam } from "@niho-finance/api/access";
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
      | "NIHO_FINANCE_ACCESS_TEAM"
      | "NIHO_FINANCE_ACCESS_AUDIENCE"
      | "NIHO_FINANCE_EMBED_ORIGINS"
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
    NIHO_FINANCE_ACCESS_TEAM: team,
    NIHO_FINANCE_ACCESS_AUDIENCE: accessAudience,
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
  if (team || accessAudience) {
    const app = webUrl(env.NIHO_FINANCE_APP_URL);
    if (
      !validAccessTeam(team) ||
      !validAccessAudience(accessAudience) ||
      !firstOwner?.trim() ||
      audience ||
      hasOidc ||
      secret ||
      systemUrl ||
      env.NIHO_FINANCE_EMBED_ORIGINS?.trim() ||
      app.protocol !== "https:" ||
      app.pathname !== "/" ||
      app.search ||
      app.hash ||
      !/^https:\/\/[^/\\?#\s]+\/?$/i.test(env.NIHO_FINANCE_APP_URL ?? "")
    )
      invalid();
    return {
      kind: "access",
      team,
      audience: accessAudience,
      origin: app.origin,
      secure: true,
      firstOwner: firstOwner.trim().toLowerCase(),
    } as const;
  }
  if (audience && (hasOidc || secret || systemUrl || firstOwner)) invalid();
  if (audience) return { kind: "iap" } as const;
  if (!hasOidc && !secret) {
    const appUrl = env.NIHO_FINANCE_APP_URL;
    if (systemUrl || firstOwner) invalid();
    if (appUrl) {
      const app = webUrl(appUrl);
      if (env.NIHO_FINANCE_ENV === "prod" || app.protocol !== "http:") invalid();
    }
    return { kind: env.NIHO_FINANCE_ENV === "prod" ? "disabled" : "local" } as const;
  }
  const app = webUrl(env.NIHO_FINANCE_APP_URL);
  if (app.pathname !== "/" || app.search || app.hash) invalid();
  if (Boolean(systemUrl) !== Boolean(secret)) invalid();
  if (secret && Array.from(secret).length < 32) invalid();
  const system = systemUrl ? webUrl(systemUrl) : undefined;
  const handoff =
    secret && system ? { secret, systemUrl: system.href, origin: system.origin } : undefined;
  if (hasOidc && (!issuer || !clientId || !clientSecret)) invalid();
  if (claim && claim !== "email" && claim !== "preferred_username") invalid();
  const tenant = issuer
    ?.match(
      /^https:\/\/login\.microsoftonline\.com\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/v2\.0$/iu,
    )?.[1]
    ?.toLowerCase();
  if (claim && !tenant) invalid();
  const oidc =
    issuer && clientId && clientSecret
      ? {
          issuer: webUrl(issuer),
          clientId,
          clientSecret,
          name: name ?? "Google",
          tenant: claim ? tenant : undefined,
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

type Methods = ReturnType<typeof signInMethods>;

export function canSignOut(methods: Methods) {
  return methods.kind === "session" || methods.kind === "access";
}

export type Entrance = "iap" | "access" | undefined;

export function entrance(methods: Methods): Entrance {
  return methods.kind === "iap" || methods.kind === "access" ? methods.kind : undefined;
}

export type SessionConfig = Extract<ReturnType<typeof signInMethods>, { kind: "session" }>;
