// Requires features: invoicing
/**
 * What is deployed: the one file, started with `node` alone outside the repository, called over HTTP.
 * Runs with the database tests of packages/db (packages/db/vitest.db.config.ts).
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PrismaClient } from "@niho-finance/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newIntegration, setExternalApi } from "../../../packages/api/test/support/api";
import { hasTestDatabase } from "../../../packages/db/test/support/database";
import { testPrisma } from "../../../packages/db/test/support/prisma";

const app = fileURLToPath(new URL("..", import.meta.url));

describe.skipIf(!hasTestDatabase)("まとめた API のサーバー", () => {
  let db: PrismaClient;
  let key: string;
  let child: ChildProcess;
  let base: string;
  let output = "";
  const directory = mkdtempSync(join(tmpdir(), "niho-finance-api-"));

  beforeAll(async () => {
    db = testPrisma();
    await setExternalApi(db, true);
    ({ key } = await newIntegration(db, "まとめたサーバーの検査", [
      "partners:read",
      "partners:write",
    ]));
    execFileSync(process.execPath, ["scripts/build.mjs"], { cwd: app, stdio: "inherit" });
    copyFileSync(join(app, "dist/server.mjs"), join(directory, "server.mjs"));
    child = spawn(process.execPath, ["server.mjs"], {
      cwd: directory,
      env: {
        PATH: process.env.PATH,
        NODE_ENV: "production",
        DATABASE_URL: process.env.DATABASE_URL,
        PORT: "0",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const port = await new Promise<number>((resolve, reject) => {
      const collect = (chunk: Buffer) => {
        output += chunk.toString();
        const listening = /"event":"listening","port":(\d+)/.exec(output);
        if (listening) resolve(Number(listening[1]));
      };
      child.stdout?.on("data", collect);
      child.stderr?.on("data", collect);
      child.once("exit", (code) => reject(new Error(`The server stopped (${code}): ${output}`)));
    });
    base = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    child?.kill("SIGKILL");
    rmSync(directory, { recursive: true, force: true });
    await setExternalApi(db, false);
  });

  const post = (once: string, body: string) =>
    fetch(`${base}/api/v1/partners`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        "Idempotency-Key": once,
      },
      body,
    });

  it("取引先を 1 件登録し、送り直しても 1 件で、読み返せる", async () => {
    const body = JSON.stringify({
      name: "架空サーバー商店",
      kind: "customer",
      externalId: "SERVER-1",
    });
    const first = await post("server-1", body);
    expect(first.status).toBe(201);
    const made = (await first.json()) as { id: string };
    const second = await post("server-1", body);
    expect([second.status, second.headers.get("idempotency-replayed")]).toEqual([201, "true"]);
    expect(await second.json()).toEqual(made);

    const list = await fetch(`${base}/api/v1/partners?externalId=SERVER-1`, {
      headers: { Authorization: `Bearer ${key}` },
    });
    expect(await list.json()).toEqual({ items: [made], next: null });
    expect(await db.partner.count({ where: { name: "架空サーバー商店" } })).toBe(1);
  });

  it("大きすぎる本文にも 413 を返し、次の要求を受ける", async () => {
    const answer = await post("server-2", JSON.stringify({ name: "x".repeat(3 * 1024 * 1024) }));
    expect([answer.status, ((await answer.json()) as { code: string }).code]).toEqual([
      413,
      "payload_too_large",
    ]);
    expect((await fetch(`${base}/api/health`)).status).toBe(200);
  });

  it("SIGTERM で、受けた要求に答えてから終わる。ログに中身を出さない", async () => {
    const stopped = new Promise((resolve) => child.once("exit", resolve));
    const status = await new Promise((resolve, reject) => {
      const last = request(`${base}/api/v1/partners`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "server-3",
          Expect: "100-continue",
        },
      });
      last.once("error", reject);
      last.once("response", (response) => {
        response.resume();
        resolve(response.statusCode);
      });
      // The server has the request and waits for its body: that is when it is told to stop.
      last.once("continue", () => {
        child.kill("SIGTERM");
        setTimeout(
          () => last.end(JSON.stringify({ name: "架空の最後の商店", kind: "vendor" })),
          200,
        );
      });
      last.flushHeaders();
    });
    expect(status).toBe(201);
    expect(await stopped).toBe(0);

    for (const hidden of [key, key.slice(3), "架空サーバー商店", "SERVER-1", "externalId"]) {
      expect(output).not.toContain(hidden);
    }
    const logged = output.split("\n").find((line) => line.includes('"event":"api"'));
    expect(JSON.parse(logged ?? "")).toEqual({
      severity: "INFO",
      event: "api",
      operation: "partners.create",
      status: 201,
      ms: expect.any(Number) as number,
      integrationId: expect.any(String) as string,
      time: expect.any(String) as string,
    });
  });
});
