import { createHash } from "node:crypto";
import { addDays } from "@niho-finance/ledger";
import type { CalendarEntry } from "./calendar-rules";

function escapeText(value: string) {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll(/\r\n?|\n/g, "\\n")
    .replaceAll(";", "\\;")
    .replaceAll(",", "\\,");
}

function fold(line: string) {
  let bytes = 0;
  let folded = "";
  for (const char of line) {
    const size = Buffer.byteLength(char);
    if (bytes + size > 75) {
      folded += "\r\n ";
      bytes = 1;
    }
    folded += char;
    bytes += size;
  }
  return folded;
}

export function serializeCalendar(input: {
  name: string;
  appUrl: string;
  withNames: boolean;
  modifiedAt: Date;
  entries: CalendarEntry[];
}) {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//NIHO Office//Calendar//JA",
    "CALSCALE:GREGORIAN",
    "X-WR-CALNAME:" + escapeText(input.name),
    "REFRESH-INTERVAL;VALUE=DURATION:PT1H",
    "X-PUBLISHED-TTL:PT1H",
  ];
  const entries = [...input.entries].sort((a, b) => a.uid.localeCompare(b.uid, "en"));
  const stamp = input.modifiedAt
    .toISOString()
    .replaceAll(/[-:]/g, "")
    .replace(/\.\d{3}Z$/, "Z");
  for (const entry of entries) {
    const showName = entry.source === "team_leave" || (input.withNames && entry.source !== "leave");
    const summary = showName && entry.name ? entry.title + " " + entry.name : entry.title;
    lines.push(
      "BEGIN:VEVENT",
      "UID:" + escapeText(entry.uid),
      "DTSTAMP:" + stamp,
      "LAST-MODIFIED:" + stamp,
      "DTSTART;VALUE=DATE:" + entry.startsOn.replaceAll("-", ""),
      "DTEND;VALUE=DATE:" + addDays(entry.endsOn, 1).replaceAll("-", ""),
      "SUMMARY:" + escapeText(summary),
      "DESCRIPTION:" + escapeText(new URL(entry.path, input.appUrl).href),
      "END:VEVENT",
    );
  }
  lines.push("END:VCALENDAR");
  const body = lines.map(fold).join("\r\n") + "\r\n";
  return { body, etag: '"' + createHash("sha256").update(body).digest("hex") + '"' };
}
