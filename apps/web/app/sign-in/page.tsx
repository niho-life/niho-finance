import { notFound } from "next/navigation";
import { loadBranding } from "@/lib/branding";
import { SignInFrame } from "@/components/app-shell/sign-in-frame";
import { buttonClass } from "@/components/ui/button";
import { appEnv } from "@/lib/env";
import { signInMethods } from "@/lib/sign-in/config";
import { safeNext } from "@/lib/sign-in/next";

export const metadata = { title: "ログイン" };

const reasons = {
  expired: "ログインの期限が切れました。",
  reused: "このログインはすでに使われています。",
  invalid: "ログイン情報を確認できませんでした。",
};

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const config = signInMethods(appEnv());
  if (config.kind !== "session") notFound();
  const { next, reason } = await searchParams;
  const message =
    typeof reason === "string" && Object.hasOwn(reasons, reason)
      ? reasons[reason as keyof typeof reasons]
      : null;
  return (
    <SignInFrame branding={await loadBranding()} title="ログイン">
      {message ? (
        <p role="alert" className="text-sm">
          {message}
        </p>
      ) : null}
      {config.oidc ? (
        <a
          className={buttonClass({ variant: "primary" })}
          href={"/sign-in/oidc?next=" + encodeURIComponent(safeNext(next))}
        >
          {config.oidc.name} でログイン
        </a>
      ) : (
        <>
          <p className="text-sm">自社のシステムから開いてください</p>
          {config.handoff?.systemUrl ? (
            <a className={buttonClass({ variant: "primary" })} href={config.handoff.systemUrl}>
              自社のシステムへ
            </a>
          ) : null}
        </>
      )}
    </SignInFrame>
  );
}
