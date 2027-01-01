// Requires features: books invoicing expenses attendance payroll
import { transpile, ModuleKind } from "typescript";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import type { request, RequestOptions } from "node:https";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  privateHosts,
  publicAddress,
  webhookTarget,
  signWebhook,
  webhookTransport,
  webhookUrl,
} from "../lib/jobs/webhook-transport";

const url = "https://hooks.example.co.jp/notice";
const target = { address: "8.8.8.8", family: 4 };
const key = "whsec_" + Buffer.alloc(32, 1).toString("base64");
const message = {
  id: "event-1",
  keys: [key, key],
  body: {
    type: "partner.created",
    timestamp: "2027-01-01T00:00:00.000Z",
    data: { id: "a", entity: "partner", externalId: null, relatedId: null },
  },
};
const prepare = () => Promise.resolve(message);

it("Standard Webhooks: libraries/go/webhook_test.go TestWebhookSign", () => {
  expect(
    signWebhook(
      "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw",
      "msg_p5jXN8AQM9LWM0D4loKWxJek",
      "1614265330",
      Buffer.from('{"test": 2432232314}'),
    ),
  ).toBe("v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=");
});

it.each([
  ["8.8.8.8", true],
  ["2606:4700:4700::1111", true],
  ["10.0.0.1", false],
  ["127.0.0.1", false],
  ["100.64.0.1", false],
  ["169.254.169.254", false],
  ["168.63.129.16", false],
  ["172.31.0.1", false],
  ["192.168.1.1", false],
  ["198.18.0.1", false],
  ["224.0.0.1", false],
  ["255.255.255.255", false],
  ["::1", false],
  ["::ffff:8.8.8.8", false],
  ["::ffff:127.0.0.1", false],
  ["::8.8.8.8", false],
  ["64:ff9b::808:808", false],
  ["2002:0808:0808::1", false],
  ["fc00::1", false],
  ["fe80::1", false],
  ["ff02::1", false],
  ["2001:db8::1", false],
  ["3fff::1", false],
] as const)("%s の公開範囲", (address, allowed) => {
  expect(publicAddress({ address, family: address.includes(":") ? 6 : 4 })).toBe(allowed);
});

it.each([
  "http://hooks.example.co.jp",
  url.replace(".jp", ".jp:444"),
  "https://a:b@hooks.example.co.jp",
  "https://@hooks.example.co.jp",
  "https://a@hooks.example.co.jp",
])("拒否 %s", (value) => expect(webhookUrl(value)).toBeNull());

function fixture(status = 200, size = 0) {
  const dns = vi.fn().mockResolvedValue([target]);
  const post = vi.fn((_url: URL, options: RequestOptions, reply: (res: PassThrough) => void) => {
    const outgoing = new EventEmitter();
    return Object.assign(outgoing, {
      end(body: Buffer) {
        const response = Object.assign(new PassThrough(), { statusCode: status });
        reply(response);
        response.end(Buffer.alloc(size));
        return body;
      },
    });
  });
  const send = webhookTransport(dns, post as unknown as typeof request);
  return { dns, post, send };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

it.each([
  "*.example.com",
  "10.0.0.0/8",
  "https://host",
  "host:0",
  "host:65536",
  "host,,other",
  "host/path",
  "host@other",
  "host:443:1",
])("起動時に拒否 %s", (value) => {
  expect(() => privateHosts(value)).toThrow("NIHO_FINANCE_WEBHOOK_PRIVATE_HOSTS");
});

it("登録と送信で同じホストとポートだけに社内の番地を許す", async () => {
  vi.stubEnv("NIHO_FINANCE_WEBHOOK_PRIVATE_HOSTS", "hooks.example.co.jp:8443, office");
  const { dns, post, send } = fixture();
  const endpoint = url.replace(".jp", ".jp:8443");
  dns.mockResolvedValue([
    { address: "10.0.0.1", family: 4 },
    { address: "fd00::1", family: 6 },
  ]);
  expect(await webhookTarget(endpoint, dns)).toMatchObject({ address: { address: "10.0.0.1" } });
  expect(await send(endpoint, prepare, 10000)).toBe("200");
  expect(await send("https://office:443", prepare, 10000)).toBe("200");
  for (const value of [url, "https://sub.office", "https://office:8443", "http://office"]) {
    expect(await webhookTarget(value, dns)).toBeNull();
    expect(await send(value, prepare, 10000)).toBe("blocked");
  }
  for (const address of [
    "127.0.0.1",
    "169.254.169.254",
    "168.63.129.16",
    "100.100.100.200",
    "::1",
    "fe80::1",
    "fd00:ec2::254",
    "fd00:ec2::23",
    "::ffff:10.0.0.1",
  ]) {
    dns.mockResolvedValue([target, { address, family: address.includes(":") ? 6 : 4 }]);
    expect(await webhookTarget(endpoint, dns)).toBeNull();
    expect(await send(endpoint, prepare, 10000)).toBe("blocked");
  }
  expect(post).toHaveBeenCalledTimes(2);
});

it("全候補を調べ、接続時に DNS を再利用せず、元の名前で TLS を検証する", async () => {
  const { dns, post, send } = fixture(204);
  dns.mockResolvedValueOnce([target]).mockResolvedValue([{ address: "10.0.0.1", family: 4 }]);
  expect(await send(url, prepare, 10_000)).toBe("204");
  const [address, options] = post.mock.calls[0]!;
  expect(address.hostname).toBe("hooks.example.co.jp");
  expect(options).toMatchObject({ agent: false, rejectUnauthorized: true, method: "POST" });
  const callback = vi.fn();
  options.lookup!(address.hostname, {}, callback);
  expect(callback).toHaveBeenCalledWith(null, target.address, 4);
  expect(dns).toHaveBeenCalledTimes(1);
  const headers = options.headers as Record<string, string>;
  expect(headers["webhook-id"]).toBe(message.id);
  const signature = signWebhook(
    key,
    message.id,
    headers["webhook-timestamp"]!,
    Buffer.from(JSON.stringify(message.body)),
  );
  expect(headers["webhook-signature"]).toBe(signature + " " + signature);
  expect(await send(url, prepare, 10_000)).toBe("blocked");
  expect(post).toHaveBeenCalledTimes(1);
});

it("候補一つだけが非公開、名前解決失敗、直前の権限失効", async () => {
  const { dns, post, send } = fixture();
  dns
    .mockResolvedValueOnce([target, { address: "fc00::1", family: 6 }])
    .mockRejectedValueOnce(new Error("dns"));
  expect(await send(url, prepare, 10000)).toBe("blocked");
  expect(await send(url, prepare, 10000)).toBe("error");
  expect(await send(url, () => Promise.resolve("excluded" as const), 10000)).toBe("excluded");
  expect(await send(url, () => Promise.resolve("paused" as const), 10000)).toBe("paused");
  expect(post).not.toHaveBeenCalled();
});

it.each([
  [302, 0, "302"],
  [410, 0, "410"],
  [200, 65536, "200"],
  [200, 65537, "200"],
] as const)("応答 %i / %i bytes", async (status, size, result) => {
  const { post, send } = fixture(status, size);
  expect(await send(url, prepare, 10000)).toBe(result);
  expect(post).toHaveBeenCalledTimes(1);
});

it("名前解決が遅れても 10 秒後には接続しない", async () => {
  vi.useFakeTimers();
  const { dns, post, send } = fixture();
  let finish!: (rows: (typeof target)[]) => void;
  dns.mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const result = send(url, prepare, 15000);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await result).toBe("timeout");
  finish([target]);
  await Promise.resolve();
  expect(post).not.toHaveBeenCalled();
});

describe("受信例", () => {
  const doc = readFileSync(new URL("../../../docs/api/README.md", import.meta.url), "utf8").split(
    "### 5.1",
  )[1]!;
  it.each(["ts", "php", "python"])("%s の文書を実行", (lang) => {
    const sample = doc.split("```" + lang + "\n")[1]!.split("```")[0]!;
    expect(sample.trim().split("\n").length).toBeLessThanOrEqual(15);
    const raw = '{"name":"架空の取引先"}';
    const ts = String(Math.floor(Date.now() / 1000));
    const sign = (time: string) => signWebhook(key, message.id, time, Buffer.from(raw));
    const invalidKeys = ["", "whsec_AQ==", "whsec_", "wrong_" + key.slice(6), key + "!"];
    const samples = [
      [message.id, ts, "v1,invalid " + sign(ts), raw, key],
      [message.id, ts, sign(ts), raw + " ", key],
      [message.id, "100", sign("100"), raw, key],
      [message.id, ts, "v2," + sign(ts).slice(3), raw, key],
      ...invalidKeys.map((invalid) => [
        message.id,
        ts,
        signWebhook(invalid, message.id, ts, Buffer.from(raw)),
        raw,
        invalid,
      ]),
      [message.id, "1".repeat(5000), sign("1".repeat(5000)), raw, key],
    ];
    const input = JSON.stringify(samples);
    const command =
      lang === "php"
        ? [
            "php",
            "-r",
            sample +
              "echo json_encode(array_map(fn($row)=>verify(...$row), json_decode(stream_get_contents(STDIN))));",
          ]
        : lang === "python"
          ? [
              "python3",
              "-c",
              sample +
                "\nimport json,sys\nprint(json.dumps([verify(*row[:3],row[3].encode(),row[4]) for row in json.load(sys.stdin)]))",
            ]
          : [
              process.execPath,
              "--input-type=module",
              "-e",
              transpile(sample, { module: ModuleKind.ESNext }) +
                '\nimport {readFileSync} from "node:fs"; console.log(JSON.stringify(JSON.parse(readFileSync(0,"utf8")).map(([id,ts,s,raw,key])=>verify(id,ts,s,Buffer.from(raw),key))))',
            ];
    expect(
      JSON.parse(execFileSync(command[0]!, command.slice(1), { input, encoding: "utf8" })),
    ).toEqual([true, ...samples.slice(1).map(() => false)]);
  });
});
