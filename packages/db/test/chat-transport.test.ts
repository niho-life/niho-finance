import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { maskedDestination, sealChatDestination, sendChat } from "../src/chat-transport";

const slack = "https://hooks.slack.com/services/test/path/demo";
const google = "https://chat.googleapis.com/v1/spaces/test/messages?key=demo&token=sample";
const teams = "https://flow.logic.azure.com/workflows/test?sig=demo";
const token = "fictional-token";
const link = "https://example.test/actions?x=1&y=2";
const company = "company";
const subject = "承認待ちの申請が 2 件あります";

function seal(service: string, value: string) {
  const form = new FormData();
  form.set("service", service);
  form.set("destination", value);
  form.set("room", "42");
  return sealChatDestination(company, form);
}

function deliver(sealed: string, fetcher: typeof fetch, url = link) {
  return sendChat(company, sealed, subject, url, () => Promise.resolve(true), fetcher);
}

beforeEach(() => {
  vi.stubEnv(
    "NIHO_FINANCE_PERSONAL_DATA_KEYS",
    JSON.stringify({
      active: "test",
      keys: { test: Buffer.alloc(32, 1).toString("base64url") },
    }),
  );
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("chat destinations", () => {
  it.each([
    "http://hooks.slack.com/services/test",
    "https://hooks.slack.com.example.test/services/test",
    "https://hooks.slack.com@other.test/services/test",
    "https://user@hooks.slack.com/services/test",
    "https://hooks.slack.com:443/services/test",
    "https://hooks.slack.com:8443/services/test",
    "https://127.0.0.1/services/test",
    "https://[::1]/services/test",
    "https://ｈooks.slack.com/services/test",
    "https://hooks。slack.com/services/test",
    "https://hooks.slack.com/services/../test",
    "https://hooks.slack.com/other",
  ])("rejects %s", (input) => {
    expect(() => seal("slack", input)).toThrow("チャットの送り先を確認してください");
  });

  it("checks the query and suffix boundaries", () => {
    expect(() => seal("google", google.split("&")[0]!)).toThrow();
    expect(() => seal("google", google + "&key=test")).toThrow();
    expect(() => seal("teams", "https://fake-logic.azure.com/test")).toThrow();
    expect(() => seal("teams", "https://xn--example.logic.azure.com/test")).toThrow();
    expect(() => seal("teams", "https://logic.azure.com/test")).toThrow();
    expect(() => seal("teams", "https://flow.api.powerplatform.com/test")).not.toThrow();
    expect(() => seal("slack", "HTTPS://HOOKS.SLACK.COM/services/test")).not.toThrow();
  });

  it("keeps the saved value of the same service when a field is empty", () => {
    const saved = seal("chatwork", token);
    const form = new FormData();
    form.set("service", "chatwork");
    form.set("destination", "");
    form.set("room", "");
    expect(maskedDestination(company, sealChatDestination(company, form, saved))).toEqual({
      service: "chatwork",
      suffix: "oken",
      room: "42",
    });
    form.set("room", "87");
    expect(maskedDestination(company, sealChatDestination(company, form, saved))?.room).toBe("87");
    form.set("service", "slack");
    expect(() => sealChatDestination(company, form, saved)).toThrow();
    form.set("service", "chatwork");
    expect(() => sealChatDestination(company, form)).toThrow();
  });

  it("binds the ciphertext to the company and requires a key", () => {
    const sealed = seal("slack", slack);
    expect(sealed).not.toContain(slack);
    expect(maskedDestination(company, sealed)).toEqual({ service: "slack", suffix: "demo" });
    expect(maskedDestination("other", sealed)).toBeNull();
    vi.stubEnv("NIHO_FINANCE_PERSONAL_DATA_KEYS", "");
    expect(() => seal("slack", slack)).toThrow("暗号化の設定を確認してください");
  });

  it("retries an uncertain timeout after ten seconds", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(AbortSignal.abort());
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error(slack));
    expect(await deliver(seal("slack", slack), fetcher)).toBe("retry");
    expect(timeout).toHaveBeenCalledWith(10000);
  });

  it("reads only the first four KiB and cancels the remaining body", async () => {
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("x".repeat(4096) + " 429"));
      },
      cancel,
    });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(stream));
    expect(await deliver(seal("teams", teams), fetcher)).toBe("sent");
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("rejects redirects and hides exceptions", async () => {
    const sealed = seal("slack", slack);
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 302 }));
    expect(await deliver(sealed, fetcher)).toBe("failed");
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBeInstanceOf(URL);
    expect(init).toMatchObject({ method: "POST", redirect: "error" });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    fetcher.mockRejectedValue(new Error(slack));
    expect(await deliver(sealed, fetcher)).toBe("retry");
  });
});

describe("chat messages", () => {
  it("escapes Slack text and requires 200 ok", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("ok"))
      .mockResolvedValueOnce(new Response("ok", { status: 201 }))
      .mockResolvedValueOnce(new Response("error"));
    const sealed = seal("slack", slack);
    expect(await deliver(sealed, fetcher, link + "<>")).toBe("sent");
    expect(JSON.parse(fetcher.mock.calls[0]?.[1]?.body as string)).toEqual({
      text: subject + "\nhttps://example.test/actions?x=1&amp;y=2&lt;&gt;",
    });
    expect(await deliver(sealed, fetcher)).toBe("failed");
    expect(await deliver(sealed, fetcher)).toBe("failed");
  });

  it("sends Google Chat text and honors the space limit", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response("{}"));
    const sealed = seal("google", google);
    expect(await deliver(sealed, fetcher)).toBe("sent");
    expect(JSON.parse(fetcher.mock.calls[0]?.[1]?.body as string)).toEqual({
      text: subject + "\n" + link,
    });
    expect(
      await sendChat(company, sealed, subject, link, () => Promise.resolve(false), fetcher),
    ).toBe("limited");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("sends an adaptive card, enforces the byte limit and detects a body 429", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("accepted"))
      .mockResolvedValueOnce(new Response("HTTP 429"));
    const sealed = seal("teams", teams);
    expect(await deliver(sealed, fetcher)).toBe("sent");
    expect(JSON.parse(fetcher.mock.calls[0]?.[1]?.body as string)).toMatchObject({
      type: "message",
      attachments: [
        {
          contentType: "application/vnd.microsoft.card.adaptive",
          contentUrl: null,
          content: {
            type: "AdaptiveCard",
            version: "1.2",
            body: [{ text: subject }],
            actions: [{ type: "Action.OpenUrl", url: link }],
          },
        },
      ],
    });
    expect(await deliver(sealed, fetcher)).toBe("retry");
    expect(await deliver(sealed, fetcher, link + "あ".repeat(10000))).toBe("failed");
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("sends a Chatwork form without markup and checks the message ID", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ message_id: "1" }))
      .mockResolvedValueOnce(Response.json({}));
    const sealed = seal("chatwork", token);
    expect(await deliver(sealed, fetcher, link + "[info]")).toBe("sent");
    const [url, init] = fetcher.mock.calls[0]!;
    expect((url as URL).href).toBe("https://api.chatwork.com/v2/rooms/42/messages");
    expect(init?.headers).toMatchObject({
      "x-chatworktoken": token,
      "content-type": "application/x-www-form-urlencoded",
    });
    expect(new URLSearchParams(init?.body as string).get("body")).toBe(
      subject + "\n" + link + "［info］",
    );
    expect(await deliver(sealed, fetcher)).toBe("failed");
  });

  it.each([400, 401, 403, 404, 410, 429, 500, 503])("classifies HTTP %i", async (status) => {
    expect(
      await deliver(seal("slack", slack), () => Promise.resolve(new Response(null, { status }))),
    ).toBe(status >= 429 ? "retry" : "stop");
  });
});
