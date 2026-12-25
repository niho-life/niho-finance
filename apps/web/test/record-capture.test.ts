import { MAX_IMAGE_BYTES } from "@niho-finance/reader";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { accountFromReading, lateReadingPatch } from "@/lib/late-reading";
import {
  parseIdList,
  pollReadings,
  POLL_INTERVAL_MS,
  POLL_LIMIT_MS,
  type ReadingSummary,
} from "@/lib/documents/reading-wait";
import { shrinkImageForReading, READING_IMAGE_MAX_SIDE } from "@/lib/reader/shrink-image";
import { canonicalNavigationRewrite, legacyNavigationTarget } from "@/lib/navigation-routes";
import {
  depositedRecordHref,
  nextRecordHref,
  parseRecordQueue,
  recordDocumentHref,
} from "@/lib/record-queue";

const summary = (id: string, state: ReadingSummary["state"]): ReadingSummary => ({
  id,
  state,
  date: null,
  amount: null,
  partnerName: null,
  recordable: true,
  staged: true,
});

function clock() {
  let time = 0;
  return {
    now: () => time,
    sleep: (ms: number) => {
      time += ms;
      return Promise.resolve();
    },
  };
}

describe("pollReadings", () => {
  it("asks one request after the other until nothing is being read", async () => {
    const answers = [[summary("a", "reading")], [summary("a", "ready")]];
    const log: string[] = [];
    const outcome = await pollReadings({
      ids: ["a", "gone"],
      load: async () => {
        log.push("start");
        await Promise.resolve();
        log.push("end");
        return answers.shift()!;
      },
      onUpdate: (rows) => log.push(rows.map((row) => row.state).join()),
      signal: new AbortController().signal,
      isVisible: () => true,
      ...clock(),
    });
    expect(outcome).toBe("done");
    expect(log).toEqual(["start", "end", "reading,manual", "start", "end", "ready,manual"]);
  });

  it("gives up after a minute on screen; hidden time does not count and failures retry", async () => {
    const time = clock();
    let hidden = 10;
    let requests = 0;
    const outcome = await pollReadings({
      ids: ["a"],
      load: () => {
        requests += 1;
        return requests === 1
          ? Promise.reject(new Error("offline"))
          : Promise.resolve([summary("a", "reading")]);
      },
      onUpdate: () => {},
      signal: new AbortController().signal,
      isVisible: () => hidden-- <= 0,
      ...time,
    });
    expect(outcome).toBe("timeout");
    expect(requests).toBe(POLL_LIMIT_MS / POLL_INTERVAL_MS + 1);
    expect(time.now()).toBeGreaterThanOrEqual(POLL_LIMIT_MS + 10 * POLL_INTERVAL_MS);
  });

  it("stops when aborted", async () => {
    const controller = new AbortController();
    const outcome = await pollReadings({
      ids: ["a"],
      load: () => {
        controller.abort();
        return Promise.resolve([summary("a", "reading")]);
      },
      onUpdate: () => expect.unreachable(),
      signal: controller.signal,
      isVisible: () => true,
      ...clock(),
    });
    expect(outcome).toBe("aborted");
  });
});

describe("lateReadingPatch", () => {
  const reading = {
    txnDate: "2026-10-02",
    amount: "2500",
    partnerId: "partner-1",
    description: "架空の但し書き",
  };
  const options = { partnerIds: new Set(["partner-1"]), descriptionMax: 60 };

  it("fills the fields, the default date included", () => {
    expect(lateReadingPatch(reading, { ...options, keep: new Set() })).toEqual({
      entryDate: "2026-10-02",
      amount: "2,500",
      partnerId: "partner-1",
      description: "架空の但し書き",
    });
  });

  it("never touches what the person changed, even when they left it empty", () => {
    expect(
      lateReadingPatch(reading, {
        ...options,
        keep: new Set(["amount", "description", "partnerId"]),
      }),
    ).toEqual({ entryDate: "2026-10-02" });
  });

  it("marks only a 科目 that is there because of the candidate", () => {
    const input = { byHand: false, accountId: "a", suggestion: "a", preferred: [undefined] };
    expect(accountFromReading(input)).toBe(true);
    expect(accountFromReading({ ...input, byHand: true })).toBe(false);
    expect(accountFromReading({ ...input, preferred: ["a"] })).toBe(false);
    expect(accountFromReading({ ...input, suggestion: undefined })).toBe(false);
  });
});

describe("記録の続き", () => {
  it("accepts well-formed ids once, at most 20", () => {
    expect(parseIdList("a,b,a,../x,,c d")).toEqual(["a", "b"]);
    const many = Array.from({ length: 30 }, (_, index) => `d${index}`).join(",");
    expect(parseIdList(many)).toHaveLength(20);
    expect(parseRecordQueue(many, "d0")).toHaveLength(20);
    expect(parseRecordQueue(many, "d0")[0]).toBe("d1");
  });

  it("builds the first and the next URL and keeps the way back", () => {
    expect(depositedRecordHref(["a"])).toBe("/record?type=expense&document=a");
    expect(depositedRecordHref(["a", "b", "c"])).toBe(
      "/record?type=expense&document=a&queue=b%2Cc",
    );
    const context = "actionReturn=%2Factions%3Fcategory%3Drecord";
    expect(nextRecordHref(["b", "c"], context)).toBe(`/record?${context}&type=expense&queue=b%2Cc`);
    expect(recordDocumentHref("b", [], context)).toBe(
      `/record?${context}&type=expense&document=b&queue=`,
    );
    expect(nextRecordHref([], context)).toBeNull();
  });

  it("keeps the queue through the URL rewrites", () => {
    const url = new URL("https://example.test/record?type=expense&document=a&queue=b");
    expect(canonicalNavigationRewrite(url)?.search).toBe(url.search);
    const old = new URL("https://example.test/entries/new?type=expense&queue=b");
    expect(legacyNavigationTarget(old)?.search).toBe(old.search);
  });
});

describe("shrinkImageForReading", () => {
  it("makes an upright JPEG under the limit and leaves the original alone", async () => {
    // Noise does not compress: the source is well over 5 MB. Orientation 6 = turned a quarter.
    const width = 3200;
    const height = 2400;
    const noise = Buffer.alloc(width * height * 3);
    for (let index = 0; index < noise.length; index += 1) noise[index] = (Math.random() * 256) | 0;
    const original = await sharp(noise, { raw: { width, height, channels: 3 } })
      .jpeg({ quality: 100 })
      .withMetadata({ orientation: 6 })
      .toBuffer();
    expect(original.byteLength).toBeGreaterThan(MAX_IMAGE_BYTES);
    const before = Buffer.from(original);

    const shrunk = await shrinkImageForReading(original);
    expect(shrunk.mime).toBe("image/jpeg");
    expect(shrunk.bytes.byteLength).toBeLessThanOrEqual(MAX_IMAGE_BYTES);
    const meta = await sharp(shrunk.bytes).metadata();
    expect([meta.width, meta.height]).toEqual([1932, READING_IMAGE_MAX_SIDE]);
    expect(meta.orientation ?? 1).toBe(1);
    expect(original.equals(before)).toBe(true);
  });

  it("is too_large when the image cannot be read", async () => {
    await expect(shrinkImageForReading(new Uint8Array([0xff, 0xd8, 0xff]))).rejects.toMatchObject({
      code: "too_large",
    });
  });
});
