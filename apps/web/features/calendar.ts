import { createElement } from "react";
import { getCalendarFeed } from "@niho-finance/db";
import { selfServiceIdentity } from "@/lib/authz";
import { db, loadCompanyFeatures } from "@/lib/data";
import type { Feature } from "./types";

export type CalendarSettingsProps = Awaited<ReturnType<typeof getCalendarFeed>>;

export const calendar: Feature = {
  routes: [],
  async CalendarSettings() {
    if (!(await loadCompanyFeatures()).calendar) return null;
    const user = await selfServiceIdentity();
    const settings = await getCalendarFeed(await db(), user);
    if (!settings.available.length && !settings.feed) return null;
    const { CalendarSettings } = await import("@/app/me/profile/calendar-settings");
    return createElement(CalendarSettings, settings);
  },
};
