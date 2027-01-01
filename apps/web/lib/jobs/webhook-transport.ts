import { createHmac } from "node:crypto";
import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { BlockList, isIP } from "node:net";
import type { WebhookSend } from "@niho-finance/db";

const privateV4 = new BlockList();
privateV4.addSubnet("10.0.0.0", 8);
privateV4.addSubnet("172.16.0.0", 12);
privateV4.addSubnet("192.168.0.0", 16);
const privateV6 = new BlockList();
privateV6.addSubnet("fc00::", 7, "ipv6");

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
blocked.addSubnet("fd00:ec2::", 64, "ipv6");
blocked.addSubnet("2001::", 23, "ipv6");
blocked.addSubnet("2001:db8::", 32, "ipv6");
blocked.addSubnet("2002::", 16, "ipv6");
blocked.addSubnet("3fff::", 20, "ipv6");

function allowedAddress(
  { address, family }: { address: string; family: number },
  allowPrivate: boolean,
) {
  if (isIP(address) !== family || address.includes("%")) return false;
  if (family === 4)
    return (allowPrivate && privateV4.check(address, "ipv4")) || !blocked.check(address, "ipv4");
  return (
    family === 6 &&
    !blocked.check(address, "ipv6") &&
    (globalV6.check(address, "ipv6") || (allowPrivate && privateV6.check(address, "ipv6")))
  );
}

export function publicAddress(candidate: { address: string; family: number }) {
  return allowedAddress(candidate, false);
}

export function privateHosts(value = process.env.NIHO_FINANCE_WEBHOOK_PRIVATE_HOSTS) {
  const hosts = new Set<string>();
  if (!value?.trim()) return hosts;
  for (const item of value.split(",")) {
    const host = item.trim().toLowerCase();
    const url = URL.parse("https://" + host);
    if (
      !url ||
      (url.host !== host && url.host + ":443" !== host) ||
      url.port === "0" ||
      (!url.hostname.startsWith("[") &&
        (url.hostname.length > 253 ||
          url.hostname
            .split(".")
            .some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))))
    )
      throw new Error("NIHO_FINANCE_WEBHOOK_PRIVATE_HOSTS の設定を確認してください");
    hosts.add(url.host);
  }
  return hosts;
}

export function webhookUrl(value: string, hosts = privateHosts()) {
  try {
    const url = new URL(value);
    if (
      !/^https:\/\/[^/\\?#@]+(?:[/?#]|$)/i.test(value) ||
      url.protocol !== "https:" ||
      (url.port && !hosts.has(url.host)) ||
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

export async function webhookTarget(value: string, resolveName: typeof lookup = lookup) {
  const hosts = privateHosts();
  const url = webhookUrl(value, hosts);
  if (!url) return null;
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = await resolveName(hostname, { all: true });
  const address = addresses[0];
  const allowPrivate = hosts.has(url.host);
  if (!address || !addresses.every((candidate) => allowedAddress(candidate, allowPrivate)))
    return null;
  return { url, address };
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
        const target = await webhookTarget(value, resolveName);
        if (!target) return finish("blocked");
        const { url, address } = target;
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
