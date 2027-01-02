import { createConnection, type Socket } from "node:net";
import { ApiError, toApiError, OPERATION_GROUPS } from "@niho-finance/api";
import { ownSql, CommitUnknown } from "@niho-finance/db/own";
import {
  ask,
  encode,
  issue,
  Lines,
  MB,
  problemError,
  result,
  resultLimit,
  type Ask,
  type Run,
} from "./protocol";
import { logEvent } from "../log";

type Task = {
  path: string;
  approval: () => Promise<boolean | null>;
  connect?: () => Socket;
  request: Omit<Run, "contract" | "remaining">;
  allow: readonly string[];
  deadline: number;
  perform: (
    ask: Exclude<Ask, { action: "sql" | "begin" | "commit" | "rollback" }>,
    signal: AbortSignal,
  ) => Promise<unknown>;
};
type Pending = { start: () => void; expire: () => void };
// What one run may have in hand at once: the box can send requests faster than they are answered,
// or stop reading its answers.
const parallel = 4;
const queue: Pending[] = [];
let active = 0;
const timeout = () => new Error("timeout");
export class OwnPaused extends Error {}
function schedule(task: Task, createDb: typeof ownSql) {
  return new Promise<unknown>((resolve, reject) => {
    if (active >= 2 && queue.length >= 8) {
      reject(
        new OwnPaused("busy", {
          cause: new ApiError(
            "rate_limited",
            "混み合っています。時間をおいてもう一度試してください",
          ),
        }),
      );
      return;
    }
    const pending: Pending = {
      expire() {
        const index = queue.indexOf(pending);
        if (index >= 0) queue.splice(index, 1);
        reject(new OwnPaused("timeout"));
      },
      start() {
        clearTimeout(timer);
        if (task.deadline <= Date.now()) {
          reject(new OwnPaused("timeout"));
          queue.shift()?.start();
          return;
        }
        active++;
        void exchange(task, createDb)
          .then(resolve, reject)
          .finally(() => {
            active--;
            queue.shift()?.start();
          });
      },
    };
    const timer = setTimeout(pending.expire, task.deadline - Date.now());
    if (active >= 2) queue.push(pending);
    else pending.start();
  });
}

export async function executeOwn(task: Task, createDb = ownSql) {
  const started = Date.now();
  try {
    return await schedule(task, createDb);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (
      task.request.kind === "api" &&
      error instanceof OwnPaused &&
      error.cause instanceof ApiError
    )
      throw error.cause;
    const kind =
      error instanceof Error &&
      ["timeout", "release", "protocol", "commit_unknown"].includes(error.message)
        ? error.message
        : "error";
    logEvent("ERROR", "own.failed", {
      operation: task.request.name,
      kind,
      elapsedMs: Date.now() - started,
    });
    if (kind === "commit_unknown") throw new ApiError("conflict", "結果を確かめてください");
    throw error;
  }
}

function exchange(task: Task, createDb: typeof ownSql) {
  const controller = new AbortController();
  const { signal } = controller;
  const write = task.allow.includes("own:write");
  const db = createDb(signal, task.deadline, write);

  const lines = new Lines(resultLimit);
  let number = 0;
  let pending = 0;
  let running = 0;
  const waiting: Ask[] = [];
  let transaction = false;
  let terminal: ReturnType<typeof result.parse> | undefined;
  let finished = false;
  let sent = false;
  const remaining = () => task.deadline - Date.now();
  const forbidden = () => new ApiError("insufficient_scope", "この操作を行う権限がありません");
  async function perform(message: Ask) {
    if (remaining() <= 0 || signal.aborted) throw timeout();
    switch (message.action) {
      case "sql":
      case "begin":
      case "rollback":
      case "commit":
        if (!write && !task.allow.includes("own:read")) throw forbidden();
        if (message.action === "sql") return db.sql(message.text, message.values, message.number);
        await db[message.action]();
        return null;
      case "call":
        if (!task.allow.includes(message.name)) throw forbidden();
        break;
      case "values.get":
      case "values.set":
        if (
          !task.allow.includes(
            "values:" + (message.action === "values.get" ? "read" : "write") + ":" + message.on,
          )
        )
          throw forbidden();
    }
    return task.perform(message, signal);
  }
  return new Promise<unknown>((resolve, reject) => {
    const timer = setTimeout(() => fail(timeout()), remaining());
    function finish() {
      if (finished) return false;
      finished = true;
      clearTimeout(timer);
      if (terminal) void db.close()?.catch(() => {});
      controller.abort();
      socket?.destroy();
      return true;
    }
    function fail(error: Error) {
      const unknown = db.committing;
      if (!finish()) return;
      if (unknown) reject(new Error("commit_unknown"));
      else if (sent || error instanceof OwnPaused) reject(error);
      else reject(new OwnPaused(error.message));
    }
    const protocol = () => fail(new Error("protocol"));
    let socket: Socket;
    async function start() {
      await db.open(() => fail(new Error("connection")));
      if (finished || remaining() <= 0) return fail(timeout());
      const approved = await task.approval();
      if (finished || remaining() <= 0) return fail(timeout());
      if (approved === null) return fail(new OwnPaused("release"));
      if (!approved)
        return fail(
          new OwnPaused("approval", {
            cause: new ApiError("insufficient_scope", "管理者の承認を待っています"),
          }),
        );
      socket = task.connect?.() ?? createConnection(task.path);
      listen();
    }
    void start().catch(() => fail(new OwnPaused("connection")));
    function next() {
      while (waiting.length && running < parallel && socket.writableLength <= MB) {
        running++;
        void respond(waiting.shift()!);
      }
      if (waiting.length) socket.pause();
      else socket.resume();
    }
    async function respond(message: Ask) {
      try {
        const response = await perform(message).then(
          (value) => ({ value: value ?? null }),
          (error) => {
            if (error instanceof CommitUnknown) throw error;
            const api = toApiError(error);
            if (!api) throw new Error("error");
            return { error: issue(api) };
          },
        );
        if (finished) return;
        if (remaining() <= 0) return fail(timeout());
        running--;
        pending--;
        const { action } = message;
        if (
          action === "commit" ||
          action === "rollback" ||
          (action === "begin" && "error" in response)
        )
          transaction = false;
        let line: string;
        try {
          line = encode({ type: "answer", number: message.number, ...response });
        } catch (error) {
          if (
            "value" in response &&
            (action === "values.set" ||
              (action === "call" &&
                OPERATION_GROUPS.some((group) =>
                  group.operations.some((op) => op.name === message.name && op.method !== "GET"),
                )))
          )
            throw new CommitUnknown();
          throw error;
        }
        socket.write(line);
        next();
      } catch (error) {
        fail(new Error(error instanceof CommitUnknown ? "commit_unknown" : "error"));
      }
    }
    function receive(raw: unknown, size: number) {
      if (!sent || finished || terminal || remaining() <= 0) throw new Error();
      if (raw && typeof raw === "object" && "type" in raw && raw.type === "ask") {
        if (size > MB) throw new Error();
        const message = ask.parse(raw);
        if (message.number !== ++number) throw new Error();
        const begin = message.action === "begin";
        const end = message.action === "commit" || message.action === "rollback";
        if (transaction ? pending || (!end && message.action !== "sql") : end || (begin && pending))
          throw new Error();
        if (begin) transaction = true;
        pending++;
        waiting.push(message);
        next();
        return;
      }
      if (pending || transaction) throw new Error();
      terminal = result.parse(raw);
      if (terminal.type === "failed" && size > MB) throw new Error();
    }
    function listen() {
      socket.on("error", () => fail(new Error("connection")));
      socket.on("close", () => fail(new Error("connection")));
      socket.on("connect", () => {
        try {
          if (remaining() <= 0) return fail(timeout());
          socket.write(
            encode({ ...task.request, type: "run", contract: 2, remaining: remaining() }),
          );
          sent = true;
        } catch {
          protocol();
        }
      });
      socket.on("end", () => {
        try {
          lines.finish();
          if (!terminal || remaining() <= 0)
            return fail(remaining() <= 0 ? timeout() : new Error("connection"));
          if (!finish()) return;
          if (terminal.type === "done") resolve(terminal.value);
          else
            reject(
              terminal.kind === "api"
                ? problemError(terminal.error, ApiError)
                : terminal.kind === "release"
                  ? new OwnPaused("release")
                  : new Error(terminal.kind),
            );
        } catch {
          protocol();
        }
      });
      socket.on("drain", next);
      socket.on("data", (chunk) => {
        try {
          lines.push(chunk, receive);
        } catch {
          protocol();
        }
      });
    }
  });
}
