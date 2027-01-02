import { createHash } from "node:crypto";
import { readCalendarFeed } from "@niho-finance/db";
import type { PublicRoute } from "./operation";
import { RateLimit } from "./rate-limit";

const READS_PER_HOUR = 60;
const UNKNOWN_PER_MINUTE = 20;

/** `/calendar/<key>.ics` (39-calendar §2). Whatever is wrong with the key, the answer is the same 404. */
export const calendarRoute: PublicRoute = {
  name: "calendar.read",
  path: "/calendar/",
  open(db) {
    const reads = new RateLimit(READS_PER_HOUR, 3_600_000);
    const unknown = new RateLimit(UNKNOWN_PER_MINUTE);
    return async (request, source, now) => {
      const { pathname } = new URL(request.url);
      const token = /^\/calendar\/([A-Za-z0-9_-]{43})\.ics$/.exec(pathname)?.[1];
      const sourceRetry = unknown.retryAfter(source, now);
      if (sourceRetry !== null) return tooMany(sourceRetry);
      if (!token) {
        unknown.add(source);
        return { status: 404 };
      }
      const key = createHash("sha256").update(token).digest("hex");
      const retry = reads.retryAfter(key, now);
      if (retry !== null) return tooMany(retry);
      // Reserve both limits before the asynchronous lookup, including concurrent requests.
      unknown.add(source);
      reads.add(key);
      let feed: Awaited<ReturnType<typeof readCalendarFeed>>;
      try {
        feed = await readCalendarFeed(db, token, now);
      } catch (error) {
        unknown.remove(source, now);
        reads.remove(key, now);
        throw error;
      }
      if (!feed) {
        reads.remove(key, now);
        return { status: 404 };
      }
      unknown.remove(source, now);

      const headers = { "Content-Type": "text/calendar; charset=utf-8", ETag: feed.etag };
      const known = request.headers
        .get("if-none-match")
        ?.split(",")
        .map((tag) => tag.trim().replace(/^W\//, ""));
      if (known?.includes(feed.etag) || known?.includes("*")) return { status: 304, headers };
      return { status: 200, headers, body: request.method === "HEAD" ? null : feed.body };
    };
  },
};

function tooMany(seconds: number) {
  return { status: 429, headers: { "Retry-After": String(seconds) } };
}
