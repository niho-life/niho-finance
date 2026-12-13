import { createHash } from "node:crypto";
import { z } from "zod";
import {
  nihoAppAccountingPageSchema,
  type NihoAppAccountingEvidence,
  type NihoAppAccountingPage,
} from "@niho-finance/db";

const BASE_PATH = "/api/internal/finance-accounting/spots";
const PAGE_BYTES = 1024 * 1024;
const REQUEST_TIMEOUT_MS = 12_000;

export class NihoAppAccountingError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

async function responseBytes(response: Response, maxBytes: number): Promise<Buffer> {
  if (!response.body || Number(response.headers.get("content-length")) > maxBytes) {
    throw new NihoAppAccountingError("取込データのサイズが上限を超えています");
  }
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(parts, size);
      size += value.byteLength;
      if (size > maxBytes)
        throw new NihoAppAccountingError("取込データのサイズが上限を超えています");
      parts.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function defaultToken(audience: string): Promise<string> {
  const { GoogleAuth } = await import("google-auth-library");
  const client = await new GoogleAuth().getIdTokenClient(audience);
  return client.idTokenProvider.fetchIdToken(audience);
}

export function createNihoAppAccountingClient(
  options: {
    origin?: string;
    audience?: string;
    fetch?: typeof fetch;
    token?: (audience: string) => Promise<string>;
  } = {},
) {
  const origin = options.origin ?? process.env.NIHO_APP_ACCOUNTING_ORIGIN;
  const audience = options.audience ?? process.env.NIHO_APP_ACCOUNTING_AUDIENCE;
  const base = z.url({ protocol: /^https$/ }).safeParse(origin);
  const parsedAudience = z.url({ protocol: /^https$/ }).safeParse(audience);
  if (!base.success || !parsedAudience.success) {
    throw new NihoAppAccountingError("NIHO アプリの接続設定を確認してください");
  }
  const targetAudience = parsedAudience.data;
  const url = new URL(base.data);
  if (url.href !== `${url.origin}/`) {
    throw new NihoAppAccountingError("NIHO アプリの接続設定を確認してください");
  }

  async function get(path: string) {
    let token: string;
    try {
      token = await (options.token ?? defaultToken)(targetAudience);
    } catch {
      throw new NihoAppAccountingError("NIHO アプリに接続する認証を取得できませんでした");
    }
    let response: Response;
    try {
      response = await (options.fetch ?? fetch)(new URL(path, url), {
        headers: { authorization: `Bearer ${token}` },
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new NihoAppAccountingError("NIHO アプリに接続できませんでした");
    }
    if (!response.ok) {
      throw new NihoAppAccountingError(
        "NIHO アプリから会計記録を取得できませんでした",
        response.status,
      );
    }
    return response;
  }

  return {
    async page(spotId: string, cursor: string | null): Promise<NihoAppAccountingPage> {
      const query = new URLSearchParams({ limit: "50" });
      if (cursor) query.set("cursor", cursor);
      const response = await get(`${BASE_PATH}/${encodeURIComponent(spotId)}/changes?${query}`);
      let result: unknown;
      try {
        result = JSON.parse((await responseBytes(response, PAGE_BYTES)).toString("utf8"));
      } catch {
        throw new NihoAppAccountingError("NIHO アプリの会計記録を読み込めませんでした");
      }
      const page = nihoAppAccountingPageSchema.safeParse(result);
      if (!page.success)
        throw new NihoAppAccountingError("NIHO アプリの会計記録の形式を確認してください");
      return page.data;
    },
    async evidence(spotId: string, evidence: NihoAppAccountingEvidence): Promise<Buffer> {
      const response = await get(
        `${BASE_PATH}/${encodeURIComponent(spotId)}/evidence/${encodeURIComponent(evidence.id)}`,
      );
      const contents = await responseBytes(response, evidence.sizeBytes);
      if (
        contents.byteLength !== evidence.sizeBytes ||
        createHash("sha256").update(contents).digest("hex") !== evidence.sha256
      ) {
        throw new NihoAppAccountingError("NIHO アプリの証憑と原本のハッシュが一致しませんでした");
      }
      return contents;
    },
  };
}
