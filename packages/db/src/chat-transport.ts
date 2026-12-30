import { createHash } from "node:crypto";
import { personalDataCipher } from "./crypto";
import { SettingsError } from "./errors";

export const CHAT_SERVICES = ["slack", "google", "teams", "chatwork"] as const;
export type ChatService = (typeof CHAT_SERVICES)[number];
export type ChatOutcome = "sent" | "retry" | "stop" | "failed";

const invalid = "チャットの送り先を確認してください";

function webhook(service: ChatService, value: string) {
  const host = /^https:\/\/([a-z0-9.-]+)\//i.exec(value)?.[1]?.toLowerCase();
  if (
    !host ||
    host
      .split(".")
      .some((part) => part.startsWith("xn--") || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(part))
  )
    return;
  if (/[\s\\#]/.test(value) || !URL.canParse(value)) return;
  const url = new URL(value);
  if (url.hostname !== host || url.protocol !== "https:") return;
  if (
    service === "slack" &&
    host === "hooks.slack.com" &&
    /^\/services\/[^/]+/.test(url.pathname)
  ) {
    return url;
  }
  if (
    service === "google" &&
    host === "chat.googleapis.com" &&
    /^\/v1\/spaces\/[A-Za-z0-9_-]+\/messages$/.test(url.pathname) &&
    ["key", "token"].every(
      (key) => url.searchParams.getAll(key).length === 1 && url.searchParams.get(key)?.trim(),
    )
  ) {
    return url;
  }
  if (
    service === "teams" &&
    (host.endsWith(".logic.azure.com") || host.endsWith(".api.powerplatform.com"))
  ) {
    return url;
  }
  return undefined;
}

function target(id: string) {
  return { field: "chat_destination" as const, id };
}

/** An empty field keeps the saved value of the same service. */
export function sealChatDestination(id: string, form: FormData, saved?: string | null) {
  const service = CHAT_SERVICES.find((item) => item === form.get("service"));
  const previous = saved ? read(id, saved) : null;
  const kept = previous?.service === service ? previous : null;
  const value = form.get("destination") || kept?.value;
  const room = form.get("room") || kept?.room;
  if (!service || typeof value !== "string" || value.length > 8192)
    throw new SettingsError(invalid);
  if (service === "chatwork") {
    if (
      typeof room !== "string" ||
      !/^[1-9]\d{0,19}$/.test(room) ||
      !/^[!-~]{4,512}$/.test(value)
    ) {
      throw new SettingsError(invalid);
    }
  } else if (!webhook(service, value)) {
    throw new SettingsError(invalid);
  }
  try {
    return personalDataCipher().encrypt(
      JSON.stringify([service, value, service === "chatwork" ? room : null]),
      target(id),
    );
  } catch {
    throw new SettingsError("暗号化の設定を確認してください");
  }
}

function open(id: string, sealed: string) {
  const [name, value, room] = JSON.parse(
    personalDataCipher().decrypt(sealed, target(id)),
  ) as unknown[];
  const service = CHAT_SERVICES.find((item) => item === name);
  if (!service || typeof value !== "string") throw new Error(invalid);
  if (service === "chatwork" && typeof room === "string" && /^[1-9]\d{0,19}$/.test(room)) {
    return {
      service,
      value,
      room,
      url: new URL("https://api.chatwork.com/v2/rooms/" + room + "/messages"),
    };
  }
  const url = webhook(service, value);
  if (!url) throw new Error(invalid);
  return { service, value, room: null, url };
}

function read(id: string, sealed: string) {
  try {
    return open(id, sealed);
  } catch {
    return null;
  }
}

export function maskedDestination(id: string, sealed: string) {
  const saved = read(id, sealed);
  if (!saved) return null;
  return { service: saved.service, suffix: saved.value.slice(-4), room: saved.room?.slice(-4) };
}

function request(
  service: ChatService,
  subject: string,
  link: string,
  token: string,
): { headers: Record<string, string>; body: string } {
  const text = subject + "\n" + link;
  if (service === "chatwork") {
    return {
      headers: { "x-chatworktoken": token, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        body: text.replaceAll("[", "［").replaceAll("]", "］"),
      }).toString(),
    };
  }
  const payload =
    service === "teams"
      ? {
          type: "message",
          attachments: [
            {
              contentType: "application/vnd.microsoft.card.adaptive",
              contentUrl: null,
              content: {
                type: "AdaptiveCard",
                version: "1.2",
                body: [{ type: "TextBlock", text: subject, wrap: true }],
                actions: [{ type: "Action.OpenUrl", title: "開く", url: link }],
              },
            },
          ],
        }
      : {
          text:
            service === "slack"
              ? text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
              : text,
        };
  return { headers: { "content-type": "application/json" }, body: JSON.stringify(payload) };
}

async function prefix(response: Response) {
  const reader = response.body?.getReader() as ReadableStreamDefaultReader<Uint8Array> | undefined;
  if (!reader) return "";
  const bytes = new Uint8Array(4096);
  let length = 0;
  try {
    while (length < bytes.length) {
      const { done, value } = await reader.read();
      if (done) break;
      const part = value.subarray(0, bytes.length - length);
      bytes.set(part, length);
      length += part.length;
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
  return new TextDecoder().decode(bytes.subarray(0, length));
}

async function outcome(service: ChatService, response: Response): Promise<ChatOutcome> {
  const { status } = response;
  if (status === 429 || status >= 500) return "retry";
  if ([400, 401, 403, 404, 410].includes(status)) return "stop";
  if (!response.ok || response.redirected) return "failed";
  const text = await prefix(response);
  if (service === "teams") return /\b429\b/.test(text) ? "retry" : "sent";
  if (service === "google") return "sent";
  if (status !== 200) return "failed";
  if (service === "slack") return text.trim() === "ok" ? "sent" : "failed";
  try {
    const { message_id: id } = JSON.parse(text) as { message_id?: unknown };
    return typeof id === "string" && id.length > 0 ? "sent" : "failed";
  } catch {
    return "failed";
  }
}

export type ChatFetch = (
  url: URL,
  init: {
    headers: Record<string, string>;
    body: string;
    method: "POST";
    redirect: "error";
    signal: AbortSignal;
  },
) => Promise<Response>;

export async function sendChat(
  id: string,
  sealed: string,
  subject: string,
  link: string,
  reserve: (service: ChatService, scope: string) => Promise<boolean>,
  fetcher: ChatFetch,
): Promise<ChatOutcome | "limited"> {
  const destination = read(id, sealed);
  if (!destination) return "stop";
  const { service, url, room, value } = destination;
  const scope =
    service +
    ":" +
    createHash("sha256")
      .update(room ?? url.pathname)
      .digest("hex");
  if (!(await reserve(service, scope))) return "limited";
  const signal = AbortSignal.timeout(10_000);
  try {
    const init = request(service, subject, link, value);
    if (service === "teams" && Buffer.byteLength(init.body) > 28 * 1024) return "failed";
    const response = await fetcher(url, {
      ...init,
      method: "POST",
      redirect: "error",
      signal,
    });
    if (!response.ok) void response.body?.cancel().catch(() => {});
    return await outcome(service, response);
  } catch {
    // A timeout or a connection error: the message may or may not have arrived.
    return "retry";
  }
}
