import type { Feature } from "./types";
export const library: Feature = {
  keys: ["library"],
  async backupDenial(db, user) {
    if (user.role === "owner") return null;
    return (await db.libraryItem.findFirst({ where: { purgedAt: null }, select: { id: true } }))
      ? "資料を含む控えは管理者だけが取得できます"
      : null;
  },
};
