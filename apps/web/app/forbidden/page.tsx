import { UNREGISTERED_USER_MESSAGE } from "@niho-finance/db";
import type { Metadata } from "next";
import { BrandMark } from "@/components/app-shell/brand-mark";
import { ButtonLink } from "@/components/ui/button";
import { ActorError } from "@/lib/actor";
import { appEnv } from "@/lib/env";

export const metadata: Metadata = { title: "この画面は開けません" };

/** Why the screen is refused (`proxy.ts` rewrites here with the reason). */
const REASONS = {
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
  const shown: Reason = isReason(reason) ? reason : "role";
  return (
    <main className="min-h-dvh px-4 pt-10 pb-16 md:px-8">
      <div className="mx-auto flex w-full max-w-[560px] flex-col gap-5">
        <div className="flex items-center gap-2.5 font-extrabold">
          <BrandMark />
          NIHO finance
        </div>
        <div className="flex flex-col gap-3 rounded-card border border-border bg-surface px-5 py-6">
          <h1 className="text-[20px] font-extrabold leading-tight">この画面は開けません</h1>
          <p className="text-[14px] leading-relaxed">{REASONS[shown]}</p>
          {shown === "unregistered" && appEnv().NIHO_FINANCE_ENV === "local" ? (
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
              <ButtonLink href="/books?tab=reports" variant="primary">
                帳簿へ
              </ButtonLink>
            </div>
          ) : null}
        </div>
      </div>
    </main>
  );
}
