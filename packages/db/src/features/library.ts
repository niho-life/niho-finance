import {
  placeCustomerFolders,
  customerEraseCounts,
  eraseCustomerLibrary,
} from "../library-customer-folders";
import { fromDbDateOrNull, todayInJapan } from "../dates";
import { pendingLibraryConfirmations } from "../library-confirmation";
import type { Feature } from "./types";
import { aiLibrary } from "./ai-library";
export const library: Feature = {
  aiTools: aiLibrary,
  keys: ["library"],
  onCustomerChange: placeCustomerFolders,
  customerEraseCounts,
  onCustomerErase: eraseCustomerLibrary,
  async *actions(db, today, options) {
    const id = options.expenseApprovalActorId;
    if (!id) return;
    const user = await db.user.findFirst({
      where: { id, role: { in: ["owner", "accountant"] } },
      select: { id: true, role: true },
    });
    if (!user) return;
    yield (await pendingLibraryConfirmations(db, user, today)).map((row) => ({
      key: "library:" + row.itemId,
      category: "deadline" as const,
      kind: "deadline" as const,
      title: "資料の確認: " + row.item.name,
      status: "確認待ち",
      label: "資料を開く",
      href: "/library/" + row.itemId,
      date: todayInJapan(row.createdAt),
      dueDate: fromDbDateOrNull(row.dueOn),
    }));
  },
  async backupDenial(db, user) {
    if (user.role === "owner") return null;
    return (await db.libraryConfirmationRequest.findFirst({ select: { id: true } })) ||
      (await db.libraryItem.findFirst({ where: { purgedAt: null }, select: { id: true } }))
      ? "資料を含む控えは管理者だけが取得できます"
      : null;
  },
};
