import { createHmac } from "node:crypto";
import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { BlockList, isIP } from "node:net";
import type { WebhookSend } from "@niho-finance/db";

const blocked = new BlockList();
for (const range of [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.0.2.0/24",
  "192.88.99.0/24",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "198.51.100.0/24",
  "203.0.113.0/24",
  "224.0.0.0/3",
  "168.63.129.16/32",
]) {
  const [address, prefix] = range.split("/");
  blocked.addSubnet(address!, Number(prefix), "ipv4");
}
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
blocked.addSubnet("2001::", 23, "ipv6");
blocked.addSubnet("2001:db8::", 32, "ipv6");
blocked.addSubnet("2002::", 16, "ipv6");
blocked.addSubnet("3fff::", 20, "ipv6");

export function publicAddress({ address, family }: { address: string; family: number }) {
  if (isIP(address) !== family || address.includes("%")) return false;
  if (family === 4) return !blocked.check(address, "ipv4");
  return family === 6 && globalV6.check(address, "ipv6") && !blocked.check(address, "ipv6");
}

export function webhookUrl(value: string) {
  try {
    const url = new URL(value);
    if (
      !/^https:\/\/[^/\\?#@]+(?:[/?#]|$)/i.test(value) ||
      url.protocol !== "https:" ||
      url.port ||
      url.username ||
      url.password ||
      url.hash
    )
      return null;
    return url;
  } catch {
    return null;
  }
}

export function signWebhook(key: string, id: string, timestamp: string, body: Buffer) {
  return (
    "v1," +
    createHmac("sha256", Buffer.from(key.slice(6), "base64"))
      .update(`${id}.${timestamp}.`)
      .update(body)
      .digest("base64")
  );
}

export function webhookTransport(resolveName: typeof lookup, post: typeof request): WebhookSend {
  return (value, prepare, timeoutMs) =>
    new Promise((resolve) => {
      const controller = new AbortController();
      const timer = setTimeout(
        () => {
          resolve("timeout");
          controller.abort();
        },
        Math.min(10_000, timeoutMs),
      );
      function finish(result: string) {
        clearTimeout(timer);
        resolve(result);
      }
      async function send() {
        const url = webhookUrl(value);
        if (!url) return finish("blocked");
        const hostname = url.hostname.replace(/^\[|\]$/g, "");
        const addresses = await resolveName(hostname, { all: true });
        const address = addresses[0];
        if (!address || !addresses.every(publicAddress)) return finish("blocked");
        if (controller.signal.aborted) return;
        const message = await prepare();
        if (controller.signal.aborted) return;
        if (typeof message === "string") return finish(message);
        const body = Buffer.from(JSON.stringify(message.body));
        const timestamp = String(Math.floor(Date.now() / 1000));
        const outgoing = post(
          url,
          {
            method: "POST",
            agent: false,
            signal: controller.signal,
            rejectUnauthorized: true,
            family: address.family,
            lookup: (_host, _options, callback) => callback(null, address.address, address.family),
            headers: {
              "content-type": "application/json",
              "content-length": body.length,
              "webhook-id": message.id,
              "webhook-timestamp": timestamp,
              "webhook-signature": message.keys
                .map((key) => signWebhook(key, message.id, timestamp, body))
                .join(" "),
            },
          },
          (response) => {
            const status = String(response.statusCode ?? "error");
            if (!status.startsWith("2")) {
              finish(status);
              response.destroy();
              return;
            }
            let size = 0;
            response.on("error", () => finish("error"));
            response.on("readable", () => {
              const chunk = response.read(65536 - size) as Buffer | null;
              if (!chunk) return;
              size += chunk.length;
              if (size === 65536) {
                finish(status);
                response.destroy();
              }
            });
            response.on("end", () => finish(status));
          },
        );
        outgoing.on("error", () => finish("error"));
        outgoing.end(body);
      }
      void send().catch(() => finish("error"));
    });
}

export const sendWebhook = webhookTransport(lookup, request);
