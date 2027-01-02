import {
  hasAssignedContracts,
  queueContractDeadlines,
  visibleContractNotices,
} from "@niho-finance/db";
import { PartnerContracts } from "@/app/contracts/partner-contracts";
import { db } from "@/lib/data";
import { notifications } from "./destinations";
import type { Feature } from "./types";

const link = { href: "/contracts", label: "契約書" };

export const contracts: Feature = {
  routes: ["contracts"],
  PartnerContracts,
  nav: {
    main: [{ ...link, key: "contracts", feature: "contracts" }],
    more: {
      key: "contracts",
      label: "契約書",
      feature: "contracts",
      items: [{ ...link, summary: "契約の期限とファイルの管理" }],
    },
    selfService: [{ ...link, enabled: true }],
  },
  async hasAssignedContracts(userId) {
    return hasAssignedContracts(await db(), userId);
  },
  notificationPaths: Object.values(notifications.contracts),
  notify: queueContractDeadlines,
  noticeKind: (kind) => kind === "contract_deadline",
  visibleNotices: visibleContractNotices,
};
