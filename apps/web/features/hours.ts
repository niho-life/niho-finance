import { canReviewHours } from "@niho-finance/db";
import type { Feature } from "./types";
export const hours: Feature = {
  routes: ["customers/hours", "me/hours"],
  customerTab: {
    key: "hours",
    feature: "hours",
    label: "工数",
    href: "/customers/hours",
    visible: (enabled, user) => enabled && canReviewHours(user),
  },
  nav: { selfService: [{ href: "/me/hours", label: "工数", enabled: true }] },
};
