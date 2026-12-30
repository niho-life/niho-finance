import { request } from "node:https";
import { Readable } from "node:stream";
import type { ChatFetch } from "@niho-finance/db";

// Next's fetch tracing records the entire webhook URL.
export const chatFetch: ChatFetch = (url, { method, headers, body, signal }) =>
  new Promise((resolve, reject) => {
    const outgoing = request(url, { method, headers, signal }, (incoming) => {
      const status = incoming.statusCode ?? 0;
      if (status < 200 || status > 599) {
        incoming.destroy();
        reject(new Error("チャットの応答を確認してください"));
        return;
      }
      if (status === 204 || status === 205 || status === 304) {
        incoming.destroy();
        resolve(new Response(null, { status }));
        return;
      }
      const stream = Readable.toWeb(incoming, {
        strategy: { highWaterMark: 1 },
      }) as ReadableStream<Uint8Array>;
      resolve(new Response(stream, { status }));
    });
    outgoing.on("error", () => reject(new Error("チャットへの送信に失敗しました")));
    outgoing.end(body);
  });
