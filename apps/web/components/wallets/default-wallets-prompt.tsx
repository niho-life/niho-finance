import { listWallets } from "@niho-finance/db";
import type { WalletKind } from "@niho-finance/ledger";
import { currentUser } from "@/lib/authz";
import { db } from "@/lib/data";
import { DefaultWalletsButton } from "./default-wallets-button";

const DEFAULT_KINDS = ["cash", "owner"] as const satisfies readonly WalletKind[];

/** A visible, explicit setup step when either standard expense source is missing. */
export async function DefaultWalletsPrompt({
  wallets: providedWallets,
  className = "",
}: {
  wallets?: readonly { kind: WalletKind; isActive: boolean }[];
  className?: string;
}) {
  const user = await currentUser();
  if (user.state === "unregistered" || user.role === "viewer") return null;
  const wallets = providedWallets ?? (await listWallets(await db()));

  const missing = DEFAULT_KINDS.some(
    (kind) => !wallets.some((wallet) => wallet.kind === kind && wallet.isActive),
  );
  if (!missing) return null;

  const hasWallets = wallets.some((wallet) => wallet.isActive);
  return (
    <section
      id="default-wallets"
      aria-labelledby="default-wallets-title"
      className={`rounded-xl border border-border bg-surface px-4 py-3.5 ${className}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 id="default-wallets-title" className="text-[14px] font-extrabold">
            {hasWallets ? "現金・役員立替の口座" : "最初の手順"}
          </h2>
          <p className="mt-1 text-[13px] text-muted">
            現金で払った経費と役員の立替を記録できるようにします。
          </p>
        </div>
        <DefaultWalletsButton />
      </div>
    </section>
  );
}
