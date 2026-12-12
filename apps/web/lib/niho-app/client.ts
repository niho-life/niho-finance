import {
  NihoAppSyncError,
  nihoAppPageSchema,
  NIHO_APP_PAGE_SIZE,
  type NihoAppFeed,
} from "@niho-finance/db";
import { Compute } from "google-auth-library";

interface ClientConfig {
  feedUrl?: string;
  evidenceUrl?: string;
  audience?: string;
}

interface ClientOptions {
  fetch?: typeof fetch;
  idToken?: (audience: string) => Promise<string>;
}

function endpoint(value: string | undefined): URL {
  let url: URL;
  try {
    url = new URL(value ?? "");
  } catch {
    throw new NihoAppSyncError("config");
  }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new NihoAppSyncError("config");
  }
  return url;
}

async function readBytes(response: Response, max: number, reason: "response" | "evidence") {
  const reader = response.body?.getReader();
  if (!reader) throw new NihoAppSyncError(reason);
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const item = await reader.read();
      if (item.done) break;
      size += item.value.byteLength;
      if (size > max) throw new NihoAppSyncError(reason);
      chunks.push(item.value);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    if (error instanceof NihoAppSyncError) throw error;
    throw new NihoAppSyncError("network");
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, size);
}

export function createNihoAppClient(config: ClientConfig, options: ClientOptions = {}) {
  let token: Promise<string> | undefined;
  let issuedAt = 0;
  const getToken = options.idToken ?? ((audience) => new Compute().fetchIdToken(audience));

  async function get(url: URL, accept: string) {
    const audience = config.audience;
    if (!audience) throw new NihoAppSyncError("config");
    // Metadata issues an hour-long token. Refresh before expiry in a long initial sync.
    if (!token || Date.now() - issuedAt >= 45 * 60_000) {
      issuedAt = Date.now();
      token = getToken(audience).catch(() => {
        token = undefined;
        throw new NihoAppSyncError("auth");
      });
    }
    const idToken = await token;
    let response: Response;
    try {
      response = await (options.fetch ?? fetch)(url, {
        headers: { authorization: `Bearer ${idToken}`, accept },
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(25_000),
      });
    } catch {
      throw new NihoAppSyncError("network");
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      const denied = [401, 403, 404].includes(response.status);
      throw new NihoAppSyncError(denied ? "auth" : "network");
    }
    return response;
  }

  const readPage: NihoAppFeed["readPage"] = async ({ spotId, changedSince, after }) => {
    const url = endpoint(config.feedUrl);
    url.searchParams.set("spotId", spotId);
    url.searchParams.set("limit", String(NIHO_APP_PAGE_SIZE));
    if (changedSince) url.searchParams.set("changedSince", changedSince);
    if (after) {
      url.searchParams.set("afterChangedAt", after.changedAt);
      url.searchParams.set("afterChangeId", after.changeId);
    }
    const body = await readBytes(await get(url, "application/json"), 2 * 1024 * 1024, "response");
    let data: unknown;
    try {
      data = JSON.parse(body.toString("utf8"));
    } catch {
      throw new NihoAppSyncError("response");
    }
    const page = nihoAppPageSchema.safeParse(data);
    if (!page.success) throw new NihoAppSyncError("response");
    return page.data;
  };

  async function readEvidence(input: {
    spotId: string;
    recordId: string;
    version: number;
    evidenceId: string;
    byteSize: number;
  }) {
    const feed = endpoint(config.feedUrl);
    const url = endpoint(config.evidenceUrl);
    if (url.origin !== feed.origin) throw new NihoAppSyncError("config");
    url.searchParams.set("spotId", input.spotId);
    url.searchParams.set("recordId", input.recordId);
    url.searchParams.set("version", String(input.version));
    url.searchParams.set("evidenceId", input.evidenceId);
    return readBytes(await get(url, "application/octet-stream"), input.byteSize, "evidence");
  }
  return { readPage, readEvidence };
}
