import { BooksLink } from "@/components/app-shell/books-context";
import { currentUser } from "@/lib/authz";
import { db, loadCompanyFeatures } from "@/lib/data";

export async function StripeSettingsLink() {
  const [user, { books }] = await Promise.all([currentUser(), loadCompanyFeatures()]);
  if (!books || user.state === "unregistered" || user.role !== "owner") return null;
  const wallet = await (
    await db()
  ).wallet.findFirst({
    where: { kind: "stripe", isActive: true },
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
  return (
    <BooksLink
      className="inline-flex min-h-11 items-center text-sm font-bold underline"
      href={wallet ? `/imports/wallets/${wallet.id}#stripe-link` : "/settings/wallets"}
    >
      Stripe の口座を設定する
    </BooksLink>
  );
}
