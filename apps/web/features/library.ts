import {
  queueLibraryConfirmations,
  removeLibraryFiles,
  visibleLibraryConfirmationNotices,
} from "@niho-finance/db";
import { getLibraryStorage } from "@niho-finance/storage";
import { CustomerLibrary } from "@/app/library/customer-library";
import { notifications } from "./destinations";
import type { Feature } from "./types";

const link = { href: "/library", label: "資料" };

export const library: Feature = {
  routes: ["library"],
  notificationPaths: Object.values(notifications.library),
  notify: queueLibraryConfirmations,
  noticeKind: (kind) => kind === "library_confirmation",
  visibleNotices: visibleLibraryConfirmationNotices,
  CustomerLibrary,
  libraryStorageReady: () => !!getLibraryStorage(),
  nav: {
    main: [{ ...link, key: "library", feature: "library" }],
    more: {
      key: "library",
      label: "資料",
      feature: "library",
      items: [{ ...link, summary: "文書・ファイルの置き場と、閲覧権限の設定" }],
    },
    selfService: [{ ...link, enabled: true }],
  },
  async runHandler(route, { prisma }) {
    if (route === "backup") {
      const storage = getLibraryStorage();
      if (storage) {
        const { failed } = await removeLibraryFiles(prisma, (key) => storage.remove(key));
        if (failed) throw new Error("資料の整理に失敗しました");
      }
    }
    return undefined;
  },
};
