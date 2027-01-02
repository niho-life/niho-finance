import { Zip, ZipPassThrough } from "fflate";
import { LIBRARY_ZIP_MAX_BYTES, LIBRARY_ZIP_MAX_ITEMS } from "@niho-finance/db/library-rules";

export function zipLimit(count: number, bytes: number) {
  return count > LIBRARY_ZIP_MAX_ITEMS
    ? "資料は2,000件までです"
    : bytes > LIBRARY_ZIP_MAX_BYTES
      ? "資料は1 GBまでです"
      : null;
}
export function libraryZip<T extends { path: string }>(
  entries: T[],
  load: (entry: T) => Promise<Uint8Array>,
  signal: AbortSignal,
) {
  let index = 0,
    stopped = false;
  const failures: string[] = [];
  let zip: Zip;
  function stop() {
    stopped = true;
    zip.terminate();
    signal.removeEventListener("abort", stop);
  }
  return new ReadableStream<Uint8Array>({
    start(controller) {
      zip = new Zip((error, bytes, final) => {
        if (error) controller.error(error);
        else controller.enqueue(bytes);
        if (final) {
          signal.removeEventListener("abort", stop);
          controller.close();
        }
      });
      signal.addEventListener("abort", stop, { once: true });
      if (signal.aborted) stop();
    },
    async pull(controller) {
      while (!stopped && index < entries.length) {
        const entry = entries[index++]!;
        let bytes: Uint8Array;
        try {
          bytes = await load(entry);
        } catch {
          failures.push(entry.path);
          continue;
        }
        if (stopped) break;
        const file = new ZipPassThrough(entry.path);
        zip.add(file);
        file.push(bytes, true);
        return;
      }
      if (stopped) {
        controller.close();
        return;
      }
      if (failures.length) {
        const file = new ZipPassThrough("読み込めなかった物.txt");
        zip.add(file);
        file.push(new TextEncoder().encode(failures.join("\r\n")), true);
      }
      zip.end();
    },
    cancel: stop,
  });
}
