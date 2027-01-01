import { createHash, randomBytes } from "node:crypto";
import { AwsClient } from "aws4fetch";

export const backupName = /^[0-9]{8}-[0-9]{6}-(daily|before)-[0-9]+\.dump$/;
export const attempt = () => randomBytes(16).toString("hex");
export type Kind = "files" | "env" | "dump";
export type Failure = "settings" | "denied" | "unreachable" | "backup";
export class Notice extends Error {}
export class Failed extends Error {
  constructor(readonly reason: Failure) {
    super(reason);
  }
}

export type Destination = {
  endpoint: string;
  region: string;
  bucket: string;
  accessKey: string;
  secretKey: string;
};

export function destination(env: Record<string, string | undefined>): Destination {
  return {
    endpoint: env.OFFSITE_ENDPOINT ?? "",
    region: env.OFFSITE_REGION ?? "",
    bucket: env.OFFSITE_BUCKET ?? "",
    accessKey: env.OFFSITE_ACCESS_KEY ?? "",
    secretKey: env.OFFSITE_SECRET_KEY ?? "",
  };
}

export function settings(domain: string, storage: Destination) {
  const { endpoint, region, bucket, accessKey: accessKeyId, secretKey: secretAccessKey } = storage;
  const url = endpoint && URL.parse(endpoint);
  if (
    !url ||
    url.protocol !== "https:" ||
    !/^https:\/\/[^/@]+\/?$/i.test(endpoint) ||
    /[\s\\?#]/.test(endpoint) ||
    !domain ||
    !/^[a-z0-9][a-z0-9.-]*$/i.test(domain) ||
    domain.includes("..") ||
    !bucket ||
    !/^[a-z0-9][a-z0-9._-]*$/i.test(bucket) ||
    !region ||
    !/^[a-z0-9-]+$/i.test(region) ||
    !accessKeyId ||
    !/^[\w+=.-]+$/.test(accessKeyId) ||
    !secretAccessKey ||
    /[\r\n\0']/.test(secretAccessKey)
  ) {
    throw new Failed("settings");
  }
  return { base: url.origin + "/" + bucket, domain, region, accessKeyId, secretAccessKey };
}

const partSize = 8 * 1024 * 1024;
const escapeXml = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
function field(xml: string, name: string) {
  const value = xml.match(new RegExp("<" + name + ">([^<]+)</" + name + ">"))?.[1];
  if (!value) throw new Failed("unreachable");
  return value.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
}

export class Storage {
  private readonly client: AwsClient;
  private readonly base: string;
  private readonly prefix: string;
  private readonly listing: string;

  constructor(
    prefix: string,
    storage: Destination,
    private readonly request = fetch,
  ) {
    const { base, domain, ...credentials } = settings(prefix, storage);
    this.base = base;
    this.prefix = domain + "/";
    this.listing = "?list-type=2&prefix=" + encodeURIComponent(this.prefix);
    this.client = new AwsClient({ ...credentials, service: "s3", retries: 0 });
  }

  private async call(
    method: string,
    key: string,
    query = "",
    body?: Uint8Array<ArrayBuffer>,
    probe = false,
    signal = AbortSignal.timeout(120_000),
  ) {
    const url = this.base + (key ? "/" + this.prefix + key : "") + query;
    try {
      const signed = await this.client.sign(url, {
        method,
        body,
        redirect: "error",
        signal,
        headers: body
          ? {
              "Content-MD5": createHash("md5").update(body).digest("base64"),
              "x-amz-content-sha256": createHash("sha256").update(body).digest("hex"),
            }
          : {},
      });
      const response = await this.request(signed);

      if (!response.ok && !(probe && response.status >= 400 && response.status < 500)) {
        await response.body?.cancel().catch(() => {});
        if (response.status === 404 && method === "GET") throw new Notice("控えが見つかりません");
        throw new Failed([401, 403].includes(response.status) ? "denied" : "unreachable");
      }
      return response;
    } catch (error) {
      if (error instanceof Failed || error instanceof Notice) throw error;
      throw new Failed("unreachable");
    }
  }

  async check(body: Uint8Array<ArrayBuffer>) {
    const key = "setup-check." + attempt() + ".age";
    const first = await this.call("PUT", key, "", body);
    const version = first.headers.get("x-amz-version-id");
    await first.body?.cancel();
    const probe = async (
      method: string,
      query = "",
      target = key,
      data?: Uint8Array<ArrayBuffer>,
    ) => {
      const result = await this.call(method, target, query, data, true);
      await result.body?.cancel();
      return result.ok;
    };
    const overwrite = !version && (await probe("PUT", "", key, body));
    // Versions keep the original, but a listed name can be hidden under a new version.
    const list = Boolean(version) && (await probe("GET", this.listing + "&max-keys=1", ""));
    const remove = await probe(
      "DELETE",
      version ? "?versionId=" + encodeURIComponent(version) : "",
    );
    return { overwrite, list, remove };
  }

  async put(key: string, stream: ReadableStream<Uint8Array>) {
    const parts: string[] = [];
    let upload = "";
    const buffer = new Uint8Array(partSize);
    let size = 0;
    const sendPart = async () => {
      const number = parts.length + 1;
      const result = await this.call(
        "PUT",
        key,
        upload + "&partNumber=" + number,
        buffer.subarray(0, size),
      );
      const etag = result.headers.get("etag");
      await result.body?.cancel();
      if (!etag) throw new Failed("unreachable");
      parts.push(`<Part><PartNumber>${number}</PartNumber><ETag>${escapeXml(etag)}</ETag></Part>`);
      size = 0;
    };
    try {
      for await (let chunk of stream) {
        while (chunk.length) {
          if (size === partSize) {
            if (!upload) {
              const start = await this.call("POST", key, "?uploads");
              upload = "?uploadId=" + encodeURIComponent(field(await start.text(), "UploadId"));
            }
            await sendPart();
          }
          const take = Math.min(chunk.length, partSize - size);
          buffer.set(chunk.subarray(0, take), size);
          size += take;
          chunk = chunk.subarray(take);
        }
      }
      if (!upload) {
        const result = await this.call("PUT", key, "", buffer.subarray(0, size));
        await result.body?.cancel();
        return;
      }
      await sendPart();
      const xml = "<CompleteMultipartUpload>" + parts.join("") + "</CompleteMultipartUpload>";
      const result = await this.call("POST", key, upload, new TextEncoder().encode(xml));
      const text = await result.text();
      if (/<Error\b/.test(text) || !/<CompleteMultipartUploadResult\b/.test(text))
        throw new Failed("unreachable");
    } catch (error) {
      if (upload) await this.call("DELETE", key, upload).catch(() => {});
      throw error;
    }
  }

  async select(requested?: string) {
    const groups = new Map<string, Map<Kind, { key: string; time: number }[]>>();
    let token = "";
    do {
      const query =
        this.listing + (token ? "&continuation-token=" + encodeURIComponent(token) : "");
      const xml = await (await this.call("GET", "", query)).text();
      if (!/<ListBucketResult\b/.test(xml)) throw new Failed("unreachable");
      for (const [, item] of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
        const full = field(item!, "Key");
        if (!full.startsWith(this.prefix)) continue;
        const key = full.slice(this.prefix.length);
        const match = key.match(/^(.+)\.(files|env|dump)\.[a-zA-Z0-9]+\.age$/);
        if (!match || !backupName.test(match[1]!) || (requested && match[1] !== requested))
          continue;
        const name = match[1]!;
        const kind = match[2] as Kind;
        const time = Date.parse(field(item!, "LastModified"));
        if (!Number.isFinite(time)) throw new Failed("unreachable");
        const group = groups.get(name) ?? new Map<Kind, { key: string; time: number }[]>();
        group.set(kind, [...(group.get(kind) ?? []), { key, time }]);
        groups.set(name, group);
      }
      const next = /<IsTruncated>\s*true\s*<\/IsTruncated>/.test(xml)
        ? field(xml, "NextContinuationToken")
        : "";
      if (next && next === token) throw new Failed("unreachable");
      token = next;
    } while (token);
    const name = [...groups.keys()]
      .filter((n) => groups.get(n)?.has("dump"))
      .sort()
      .at(-1);
    if (!name) throw new Notice("控えが見つかりません");
    const group = groups.get(name)!;
    // Resent copies are equal, and the first one cannot be forged later with the server's key.
    for (const copies of group.values()) copies.sort((a, b) => a.time - b.time);
    return { name, group };
  }

  async get(key: string, stop: AbortSignal) {
    const controller = new AbortController();
    const expire = () => controller.abort(new Failed("unreachable"));
    let timer = setTimeout(expire, 120_000);
    const signal = AbortSignal.any([controller.signal, stop]);
    const response = await this.call("GET", key, "", undefined, false, signal).finally(() =>
      clearTimeout(timer),
    );
    if (!response.body) throw new Failed("unreachable");
    const reader = response.body.getReader();
    return new ReadableStream<Uint8Array>({
      async pull(stream) {
        timer = setTimeout(() => {
          expire();
          stream.error(controller.signal.reason);
          void reader.cancel().catch(() => {});
        }, 120_000);
        try {
          const { done, value } = await reader.read();
          if (controller.signal.aborted) return;
          if (done) stream.close();
          else stream.enqueue(value);
        } finally {
          clearTimeout(timer);
        }
      },
      cancel() {
        clearTimeout(timer);
        return reader.cancel();
      },
    });
  }
}
