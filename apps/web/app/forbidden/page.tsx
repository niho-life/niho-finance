import { features } from "@/features";
import { UNREGISTERED_USER_MESSAGE } from "@niho-finance/db";
import type { Metadata } from "next";
import { loadBranding } from "@/lib/branding";
import { SignInFrame } from "@/components/app-shell/sign-in-frame";
import { SignOutButton } from "@/components/app-shell/sign-out-button";
import { canSignOut, signInMethods } from "@/lib/sign-in/config";
import { ButtonLink } from "@/components/ui/button";
import { ActorError } from "@/lib/actor";
import { appEnv } from "@/lib/env";

export const metadata: Metadata = { title: "この画面は開けません" };

/** Why the screen is refused (`proxy.ts` rewrites here with the reason). */
const REASONS = {
  hours: "全員の工数を見る権限がありません。管理者に確認してください",
  dealProfit: "案件の収支を扱う権限がありません。管理者に確認してください",
  customers: "顧客を扱う権限がありません。管理者に確認してください",
  payroll: "給与を扱う権限がありません。管理者に確認してください",
  employee: "この画面を開く権限がありません",
  role: "閲覧の役割では帳簿の「損益・残高」、書き出し、帳簿へのコメントを使えます",
  unregistered: UNREGISTERED_USER_MESSAGE,
  unverified: new ActorError().message,
} as const;

type Reason = keyof typeof REASONS;

function isReason(value: unknown): value is Reason {
  return typeof value === "string" && Object.hasOwn(REASONS, value);
}

/**
 * 権限の画面 (23-users-and-expenses §3.3): outside the app frame, without navigation. 閲覧 gets the
 * way back to the reports tab in 帳簿.
 */
export default async function ForbiddenPage({ searchParams }: PageProps<"/forbidden">) {
  const { reason } = await searchParams;
  const env = appEnv();
  const signOut = canSignOut(signInMethods(env));
  const shown: Reason = isReason(reason) ? reason : "role";
  return (
    <SignInFrame branding={await loadBranding()} title="この画面は開けません">
      <p className="text-[14px] leading-relaxed">{REASONS[shown]}</p>
      {shown === "unregistered" && !signOut && env.NIHO_FINANCE_ENV === "local" ? (
        // Only without IAP: a worktree whose `.env` still has v1's `NIHO_FINANCE_ACTOR=owner`.
        <p className="text-[13px] leading-relaxed text-muted">
          開発環境では、<code>.env</code> の <code>NIHO_FINANCE_ACTOR</code>{" "}
          を利用者に登録したメール（seed した DB では <code>owner@example.com</code>
          ）にして、開発サーバを起動し直してください。
        </p>
      ) : null}
      {shown === "employee" ? (
        <ButtonLink href="/me" variant="primary">
          本人の画面へ戻る
        </ButtonLink>
      ) : null}
      {shown === "role" ? (
        <div className="mt-1">
          {features.some((feature) => feature.actionDetails) ? (
            <ButtonLink href="/books?tab=reports" variant="primary">
              帳簿へ
            </ButtonLink>
          ) : (
            <ButtonLink href="/" variant="primary">
              ホームへ
            </ButtonLink>
          )}
        </div>
      ) : null}
      {signOut ? <SignOutButton switchAccount={shown === "unregistered"} /> : null}
    </SignInFrame>
  );
}
