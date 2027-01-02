import { duplexPair } from "node:stream";
import type { Socket } from "node:net";
import { expect, it, vi } from "vitest";
import { OPERATION_GROUPS } from "@niho-finance/api";
import { executeOwn } from "./exchange";
import { encode } from "./protocol";

const commit = vi.hoisted(() => ({ pending: false, close: vi.fn() }));
vi.mock("@niho-finance/db/own", () => ({
  CommitUnknown: class extends Error {},
  ownSql: () => ({
    open: async () => {},
    begin: () => Promise.resolve(),
    commit: () => {
      commit.pending = true;
      return new Promise(() => {});
    },
    close: commit.close,
    get committing() {
      return commit.pending;
    },
  }),
}));
function run(answers: string[], value: unknown = null, allow = ["own:write"]) {
  return executeOwn({
    approval: () => Promise.resolve(true),
    path: "",
    connect() {
      const [socket, peer] = duplexPair();
      peer.on("data", () => {
        const response = answers.shift();
        if (response && answers.length) peer.write(response);
        else if (response) peer.end(response);
        else peer.end();
      });
      queueMicrotask(() => socket.emit("connect"));
      return socket as Socket;
    },
    deadline: Date.now() + 1000,
    request: {
      type: "run",
      kind: "api",
      name: "POST /test",
      hash: "0".repeat(64),
      input: {},
      user: null,
      key: "retry",
      today: "2027-01-01",
    },
    allow,
    perform: () => Promise.resolve(value),
  });
}
// The set of features decides which operations exist.
const writes = OPERATION_GROUPS.flatMap((group) => group.operations)
  .filter((operation) => operation.method !== "GET")
  .slice(0, 1);
it.each([
  ["values:write:partner", { action: "values.set", on: "partner", id: "1", values: {} }],
  ...writes.map(({ name }) => [name, { action: "call", name, input: {}, key: "retry" }] as const),
] as const)("%s の後に答えが収まらないときは結果の確認を求める", async (permission, ask) => {
  const answers = [
    encode({ type: "ask", number: 1, ...ask }),
    encode({ type: "done", value: null }),
  ];
  await expect(run(answers, "x".repeat(1048576), [permission])).rejects.toMatchObject({
    code: "conflict",
    message: "結果を確かめてください",
  });
});
it("確定待ちの切断だけに結果の確認を求める", async () => {
  const begin = encode({ type: "ask", action: "begin", number: 1 });
  await expect(run([begin])).rejects.toThrow("connection");
  const end = encode({ type: "ask", action: "commit", number: 2 });
  await expect(run([begin, end])).rejects.toMatchObject({
    code: "conflict",
    message: "結果を確かめてください",
  });
});
