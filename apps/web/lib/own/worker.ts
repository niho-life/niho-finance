import { createReadStream, createWriteStream } from "node:fs";
import {
  ApiError,
  type Declaration,
  type Finance,
  type OwnQuery,
  type OwnSql,
  type Change,
  type ChangeName,
} from "./server";
import {
  answer,
  encode,
  issue,
  Lines,
  problemError,
  resultLimit,
  run,
  type Ask,
  type Run,
} from "./protocol";

type Request = Ask extends infer A ? (A extends Ask ? Omit<A, "type" | "number"> : never) : never;
function finance(request: Run, send: (ask: Request) => Promise<unknown>) {
  const query: OwnQuery = async (parts, ...values) => {
    if (
      !Array.isArray(parts) ||
      !Array.isArray(parts.raw) ||
      !Object.isFrozen(parts) ||
      !Object.isFrozen(parts.raw) ||
      parts.length !== values.length + 1
    )
      throw new TypeError("Use a SQL template");
    const text = parts.reduce((sql, part, i) => sql + "$" + i + part);
    return (await send({
      action: "sql",
      text,
      values: values.map((v) =>
        v instanceof Date ? v.toISOString() : typeof v === "bigint" ? String(v) : v,
      ),
    })) as never;
  };
  const sql: OwnSql = Object.assign(query, {
    transaction: async <T>(fn: (sql: OwnQuery) => Promise<T>) => {
      await send({ action: "begin" });
      let value: T;
      try {
        value = await fn(query);
      } catch (error) {
        await send({ action: "rollback" });
        throw error;
      }
      await send({ action: "commit" });
      return value;
    },
  });
  return {
    user: request.user,
    today: () => request.today,
    sql,
    call: (name: string, input: unknown, options?: { key: string }) =>
      send({ action: "call", name, input: input as never, key: options?.key ?? null }),
    values: {
      get: (on: AskTarget, id: string) => send({ action: "values.get", on, id }),
      set: async (on: AskTarget, id: string, values: Record<string, never>) => {
        await send({ action: "values.set", on, id, values });
      },
    },
  };
}
type AskTarget = Extract<Ask, { action: "values.get" }>["on"];

export function start(own: Declaration) {
  const input = createReadStream("", { fd: 3 });
  const output = createWriteStream("", { fd: 4 });
  const lines = new Lines();
  const pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();
  let number = 0;
  let started = false;
  function send(ask: Request) {
    return new Promise<unknown>((resolve, reject) => {
      const id = ++number;
      const line = encode({ type: "ask", number: id, ...ask });
      pending.set(id, { resolve, reject });
      output.write(line);
    });
  }
  async function execute(request: Run) {
    const context = finance(request, send);
    if (request.kind === "change") {
      const handler = own.changes[request.name as ChangeName];
      await handler!.run(context as never, request.input as Change);
      return null;
    }
    const api = own.api.find((a) => a.method + " " + a.path === request.name);
    if (!api) throw new Error();
    const parsed = await api.input.safeParseAsync(request.input);
    if (!parsed.success) throw new ApiError("invalid_request", "入力を確かめてください");
    // A build without operations has no name to call, so the two types do not overlap there.
    const user = context as unknown as Finance;
    if (api.method === "GET") return api.run(user, parsed.data);
    if (!request.key) throw new ApiError("invalid_request", "キーを確認してください");
    return api.run(user, parsed.data, request.key);
  }
  function fail(error: unknown) {
    if (error instanceof ApiError) {
      try {
        output.end(encode({ type: "failed", kind: "api", error: issue(error) }));
        return;
      } catch {
        /* Invalid public error. */
      }
    }
    output.end(encode({ type: "failed", kind: "error" }));
  }
  // A promise the company's code did not await. Node would wait for `input` before it exits.
  process.once("uncaughtException", () => fail(null));
  input.on("data", (chunk) =>
    lines.push(Buffer.from(chunk), (raw) => {
      if (!started) {
        started = true;
        void execute(run.parse(raw))
          .then((value) => output.end(encode({ type: "done", value }, resultLimit)))
          .catch(fail);
        return;
      }
      const response = answer.parse(raw);
      const task = pending.get(response.number);
      if (!task) throw new Error("unexpected answer");
      pending.delete(response.number);
      if ("error" in response) task.reject(problemError(response.error, ApiError));
      else task.resolve(response.value);
    }),
  );
}
