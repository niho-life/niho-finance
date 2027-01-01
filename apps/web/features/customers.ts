import type { Feature } from "./types";
import { navigation } from "./destinations";

const entry = { label: "顧客・案件", href: navigation.customers.tasks };
export const customers: Feature = {
  routes: ["customers"],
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
