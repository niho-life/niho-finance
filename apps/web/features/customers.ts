import { queueCustomerTasksDue } from "@niho-finance/db";
import { mailSource } from "@/lib/mail";
import type { Feature } from "./types";
import { navigation, notifications } from "./destinations";

const entry = { label: "顧客・案件", href: navigation.customers.tasks };
export const customers: Feature = {
  routes: ["customers"],
  notificationPaths: Object.values(notifications.customers),
  async notify(db, startedAt) {
    if ((await mailSource("internal", { db })).mode === "smtp")
      await queueCustomerTasksDue(db, startedAt);
  },
  nav: {
    main: [{ ...entry, key: "customers", feature: "customers" }],
    more: {
      key: "customers",
      label: entry.label,
      feature: "customers",
      items: [{ ...entry, summary: "予定・顧客・案件" }],
    },
    personFirst: true,
    selfService: [{ ...entry, enabled: true }],
  },
};
