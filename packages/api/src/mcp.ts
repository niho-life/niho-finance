import { z } from "zod";
import {
  aiTools,
  appendAuditLog,
  todayInJapan,
  type AiCaller,
  type AiTool,
  type Db,
} from "@niho-finance/db";
import { readBytes } from "./read-bytes";
import { ApiError } from "./errors";

const current = "2026-07-28";
const legacy = ["2025-11-25", "2025-06-18"];
const supported = [current, ...legacy];
const serverInfo = { name: "NIHO Office", version: "1.0.0" };
const versionKey = "io.modelcontextprotocol/protocolVersion";
/** What a modern result carries: the version has no handshake to introduce the server in. */
const complete = {
  resultType: "complete",
  _meta: { "io.modelcontextprotocol/serverInfo": serverInfo },
};
const cache = { ttlMs: 300000, cacheScope: "private" };
const object = z.record(z.string(), z.unknown());
const rpc = z.strictObject({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.int()]).optional(),
  method: z.string(),
  params: z.unknown().optional(),
});
const call = z.strictObject({
  name: z.string(),
  arguments: object.optional(),
  _meta: object.optional(),
});
const init = z.strictObject({
  protocolVersion: z.string(),
  capabilities: object,
  clientInfo: z.looseObject({ name: z.string(), version: z.string() }),
  _meta: object.optional(),
});

/** `Mcp-Name` may carry a name outside plain ASCII as `=?base64?…?=`. */
function headerValue(value: string | null) {
  const encoded = value && /^=\?base64\?([A-Za-z0-9+/]*={0,2})\?=$/.exec(value)?.[1];
  return encoded ? Buffer.from(encoded, "base64").toString("utf8") : value;
}

export function toolList(tools: readonly AiTool[]) {
  return tools.map((t) => ({
    name: t.name,
    title: t.title,
    description: t.description,
    inputSchema: z.toJSONSchema(t.input),
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  }));
}

export async function mcp(
  db: Db,
  request: Request,
  caller: AiCaller,
  now: Date,
  appUrl: string | undefined,
  reserve: () => Promise<boolean>,
  onError: (error: unknown) => void,
) {
  let id: string | number | null = null;
  const error = (code: number, message: string, status = 400, data?: object) => ({
    status,
    body: { jsonrpc: "2.0", id, error: { code, message, data } },
  });
  const success = (result: object) => ({ status: 200, body: { jsonrpc: "2.0", id, result } });
  let body: unknown;
  try {
    body = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(await readBytes(request, 1)),
    );
  } catch (e) {
    if (e instanceof ApiError && e.status === 413) return error(-32600, "本文が大きすぎます", 413);
    return error(-32700, "JSON を読み取れません");
  }
  const parsed = rpc.safeParse(body);
  if (!parsed.success) return error(-32600, "要求の形を確かめてください");
  const { method } = parsed.data;
  id = parsed.data.id ?? null;
  const invalid = () => error(-32602, "入力を確かめてください");
  const fields = object.safeParse(parsed.data.params === undefined ? {} : parsed.data.params);
  if (!fields.success) return invalid();
  const params = fields.data;
  const meta = object.optional().safeParse(params._meta);
  if (!meta.success) return invalid();
  const version = meta.data?.[versionKey];
  const header = request.headers.get("MCP-Protocol-Version");
  if (version !== undefined && typeof version !== "string") return invalid();
  if (version !== undefined && header !== null && version !== header)
    return error(-32020, "版が一致しません");
  if (
    (version !== undefined && !supported.includes(version)) ||
    (header !== null && !supported.includes(header))
  )
    return error(-32022, "この版は使えません", 400, { supported, requested: version ?? header });
  const modern = version === current;
  if (modern !== (header === current)) return error(-32020, "版が一致しません");
  if (
    modern &&
    (request.headers.get("Mcp-Method") !== method ||
      (method === "tools/call" && headerValue(request.headers.get("Mcp-Name")) !== params.name))
  )
    return error(-32020, "見出しと本文が一致しません");
  if (!modern && method.startsWith("notifications/") && id === null)
    return { status: 202, body: null };
  if (id === null) return error(-32600, "要求の ID が要ります");
  if (!modern && method === "initialize") {
    const input = init.safeParse(params);
    if (!input.success) return invalid();
    const requested = input.data.protocolVersion;
    return success({
      protocolVersion: legacy.includes(requested) ? requested : legacy[0],
      capabilities: { tools: {} },
      serverInfo,
    });
  }
  const answer = (result: object) => success(modern ? { ...complete, ...result } : result);
  const failure = (text: string) => answer({ isError: true, content: [{ type: "text", text }] });
  if (modern && method === "server/discover")
    return answer({ supportedVersions: supported, capabilities: { tools: {} }, ...cache });
  if (!modern && method === "ping") return success({});
  if (method !== "tools/list" && method !== "tools/call")
    return error(-32601, "この操作はありません", modern ? 404 : 200);
  const tools = aiTools(caller.user, caller.enabled, caller.areas);
  if (method === "tools/list") {
    if (Object.keys(params).some((k) => k !== "_meta")) return invalid();
    return answer({ tools: toolList(tools), ...(modern && cache) });
  }
  const input = call.safeParse(params);
  if (!input.success) return invalid();
  const tool = tools.find((t) => t.name === input.data.name);
  if (!tool)
    return failure(
      input.data.name === "get_customer" || input.data.name === "get_library_item"
        ? "見つかりません"
        : "この道具は使えません",
    );
  const args = input.data.arguments ?? {};
  if (!tool.input.safeParse(args).success) return failure("入力を確かめてください");
  try {
    if (!(await reserve())) return failure("要求が多すぎます。時間をおいてください");
    const result = await tool.run(
      db,
      { user: caller.user, enabled: caller.enabled, today: todayInJapan(now), appUrl },
      args,
    );
    const text = JSON.stringify(result);
    const one = result.item ?? (result.items?.length === 1 ? result.items[0] : undefined);
    const readId = (one as { id?: string } | undefined)?.id;
    if (text.length > 100000) return failure("条件を足してください");
    await appendAuditLog(db, {
      action: "ai.read",
      actor: caller.user.email,
      entity: "ai_connection",
      entityId: caller.connection.id,
      after: {
        userId: caller.user.id,
        client: caller.connection.client,
        tool: tool.name,
        count: result.count,
        ...(readId && { id: readId }),
      },
    });
    if (result.message === "見つかりません") return failure(result.message);
    return answer({ content: [{ type: "text", text }], structuredContent: result });
  } catch (e) {
    onError(e);
    return failure("読み取れませんでした");
  }
}
