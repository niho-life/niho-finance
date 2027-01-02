import type { CalendarSettingsProps } from "@/features/calendar";
import { formatDateTime } from "@/lib/format";
import { CalendarControls } from "./calendar-controls";

export function CalendarSettings({ available, feed }: CalendarSettingsProps) {
  return (
    <CalendarControls
      available={available}
      feed={
        feed
          ? {
              sources: feed.sources,
              withNames: feed.withNames,
              lastReadAt: feed.lastReadAt ? formatDateTime(feed.lastReadAt) : null,
            }
          : null
      }
    />
  );
}
