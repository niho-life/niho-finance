import { duplexPair } from "node:stream";
import type { Socket } from "node:net";
import { expect, it, vi } from "vitest";
import { executeOwn } from "./exchange";
import { encode } from "./protocol";

const commit = vi.hoisted(() => ({ pending: false, close: vi.fn() }));
vi.mock("@niho-finance/db/own", () => ({
  ownSql: () => ({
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
function run(answers: string[]) {
  return executeOwn({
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
      key: null,
      today: "2027-01-01",
    },
    allow: ["own:write"],
    perform: () => Promise.resolve(null),
  });
}
it("確定待ちの切断だけに結果の確認を求める", async () => {
  const begin = encode({ type: "ask", action: "begin", number: 1 });
  await expect(run([begin])).rejects.toThrow("connection");
  const end = encode({ type: "ask", action: "commit", number: 2 });
  await expect(run([begin, end])).rejects.toMatchObject({
    code: "conflict",
    message: "結果を確かめてください",
  });
});
