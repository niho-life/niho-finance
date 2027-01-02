import type { CalendarDate } from "@niho-finance/ledger";

export const CALENDAR_SOURCES = ["tasks", "leave", "team_leave", "deadlines", "contracts"] as const;

export type CalendarSource = (typeof CALENDAR_SOURCES)[number];

export const CALENDAR_SOURCE_LABELS: Record<CalendarSource, string> = {
  tasks: "次の予定",
  leave: "自分の休暇",
  team_leave: "全員の休暇",
  deadlines: "期限",
  contracts: "担当の契約の期限",
};

export type CalendarEntry = {
  uid: string;
  source: CalendarSource;
  title: string;
  name: string | null;
  startsOn: CalendarDate;
  endsOn: CalendarDate;
  path: string;
};
