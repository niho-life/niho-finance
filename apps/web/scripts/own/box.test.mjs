import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { duplexPair } from "node:stream";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createRequire } from "node:module";
const load = createRequire(import.meta.url);
const { ApiError } = load("@niho-finance/api");
import { executeOwn } from "../../lib/own/exchange.ts";
import { Lines, encode, MB } from "../../lib/own/protocol.ts";
import { testBox } from "./test-box.mjs";

const task = (own, name, input, extra = {}) =>
  executeOwn(
    {
      approval: async () => true,
      path: own.path,
      connect: own.connect,
      deadline: Date.now() + 3000,
      request: {
        type: "run",
        kind: "api",
        hash: own.hash,
        name,
        input,
        user: { role: "viewer", name: null, id: "1" },
        today: "2027-01-01",
        key: name.startsWith("GET ") ? null : "retry",
      },
      allow: own.manifest.api.find((a) => a.method + " " + a.path === name).allow,
      perform: async (ask) => ({ id: ask.input.id }),
      ...extra,
    },
    () => ({ open: async () => {}, close: async () => {} }),
  );
test("改行・UTF-8・長さ", () => {
  const lines = new Lines();
  const values = [];
  const bytes = Buffer.from(encode("訪問") + encode(1) + encode(2));
  lines.push(bytes.subarray(0, 2), (v) => values.push(v));
  lines.push(bytes.subarray(2), (v) => values.push(v));
  assert.deepEqual(values, ["訪問", 1, 2]);
  lines.finish();
  lines.push(Buffer.alloc(MB), () => {});
  assert.throws(() => lines.finish());
  assert.throws(() => lines.push(Buffer.alloc(1), () => {}));
  assert.throws(() => new Lines().push(Buffer.from([34, 255, 34, 10]), () => {}));
  const result = new Lines(MB * 4);
  assert.throws(() => result.push(Buffer.alloc(MB + 1), () => {}));
  const long = Buffer.from(encode({ type: "done", value: "a".repeat(MB) }, MB * 4));
  const large = new Lines(MB * 4);
  large.push(long.subarray(0, 1), () => {});
  large.push(long.subarray(1), (value) => assert.equal(value.value.length, MB));
});
test("見本の箱を実行する", async (t) => {
  for (const sample of ["own", "own-employees"]) {
    const dir = resolve("apps/web/samples", sample);
    if (!existsSync(dir)) continue;
    const own = await testBox(t, dir);
    const visits = sample === "own";
    const name = visits ? "POST /visits" : "POST /trainings";
    const input = visits
      ? { partnerId: "p", on: "2027-01-01", memo: "訪問" }
      : { employeeId: "e", on: "2027-01-01", name: "研修", expiresOn: "2028-01-01" };
    await assert.rejects(task(own, name, { ...input, on: "bad" }), { code: "invalid_request" });
    if (visits)
      assert.deepEqual(
        await task(
          own,
          "GET /partners",
          {},
          { perform: async () => ({ items: [{ name: "訪問先", id: "p" }] }) },
        ),
        [{ name: "訪問先", id: "p" }],
      );
  }
});
const hostile = resolve("apps/web/test/own-hostile");
const hostileTest = existsSync(hostile) ? test : test.skip;
hostileTest("異常終了と権限の拒否の後も次の要求を処理する", async (t) => {
  const own = await testBox(t, hostile);
  const run = (mode, options) => task(own, "GET /test", { mode }, options);
  assert.deepEqual(await run("env"), []);
  assert.deepEqual(await run("stdout"), { ok: true });
  assert.deepEqual(await run("parallel"), [{ id: "1" }, { id: "2" }]);
  assert.deepEqual(
    await run("catch", {
      perform: async () => {
        throw new ApiError("not_found", "対象がありません");
      },
    }),
    new ApiError("not_found", "対象がありません").toProblem(),
  );
  await assert.rejects(run("read", { allow: ["values:write:partner"] }), {
    code: "insufficient_scope",
  });
  await assert.rejects(run("sql", { allow: [] }), { code: "insufficient_scope" });
  await assert.rejects(run("error"), { code: "rejected", message: "入力を確認してください" });
  await assert.rejects(run("unawaited"), { message: "error" });
  for (const mode of [
    "exit",
    "loop",
    "heap",
    "secret",
    "large",
    "oversized",
    "spawn",
    "grandchild",
    "write",
    "call",
    "values",
    "many",
  ]) {
    const deadline = Date.now() + (mode === "loop" ? 300 : 3000);
    await assert.rejects(run(mode, { deadline }), (e) => !String(e).includes("private"), mode);
    assert.deepEqual(await run("ok"), { ok: true }, mode);
  }
  await assert.rejects(
    task({ ...own, hash: "0".repeat(64) }, "GET /test", { mode: "ok" }),
    /release/,
  );
  assert.deepEqual(await run("ok"), { ok: true });
});
test("行と番号の異常・取引中の call・終了後の行を断る", async () => {
  const call = (number) =>
    encode({
      type: "ask",
      number,
      action: "call",
      name: "partners.get",
      key: null,
      input: { id: "p" },
    });
  const done = encode({ type: "done", value: 1 });
  const answers = [
    call(2),
    call(1) + call(1),
    done + call(1),
    done + done,
    encode({ type: "ask", action: "unknown", number: 1 }),
    encode({ type: "ask", action: "begin", number: 1 }) + call(2),
    call(1).trim(),
    "x".repeat(MB + 1),
    call(1).replace('"id":"p"', '"id":"' + "x".repeat(MB) + '"'),
    done,
  ];
  const own = {
    path: "",
    hash: "0".repeat(64),
    manifest: { api: [{ method: "GET", path: "/test", allow: ["partners.get"] }] },
    connect() {
      const [socket, peer] = duplexPair();
      peer.on("error", () => {});
      peer.once("data", () => peer.end(answers.shift()));
      queueMicrotask(() => socket.emit("connect"));
      return socket;
    },
  };
  while (answers.length > 1) await assert.rejects(task(own, "GET /test", {}));
  assert.equal(await task(own, "GET /test", {}), 1);
});
hostileTest("箱は子の後始末を待つ接続を2件まで受け付ける", async (t) => {
  const own = await testBox(t, hostile);
  const { connect } = load(join(own.dist, "box.mjs"));
  const sockets = Array.from({ length: 5 }, () => duplexPair());
  t.after(() => sockets.flat().forEach((socket) => socket.destroy()));
  for (const [socket] of sockets) connect(socket);
  assert.deepEqual(
    sockets.map(([socket]) => socket.destroyed),
    [false, false, false, false, true],
  );
});

hostileTest("待ち時間と上限を守る", async (t) => {
  const own = await testBox(t, hostile);
  const run = (ms) => task(own, "GET /test", { mode: "loop" }, { deadline: Date.now() + ms });
  const tasks = Array.from({ length: 10 }, () => run(500));
  const all = Promise.allSettled(tasks);
  await assert.rejects(run(500), { code: "rate_limited" });
  await sleep(50);
  assert.ok((await all).every((result) => result.status === "rejected"));
  assert.deepEqual(await task(own, "GET /test", { mode: "ok" }), { ok: true });
});
