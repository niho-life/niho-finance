import { createHash } from "node:crypto";
import { request, type IncomingHttpHeaders } from "node:http";
import { Duplex, PassThrough } from "node:stream";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { inputSchema, runOperation } from "@niho-finance/parts/operation";
import { attendancePart } from "@niho-finance/parts/attendance";
import { payrollPart } from "@niho-finance/parts/payroll";
import monthly from "../../../packages/parts/parts/payroll/examples/monthly.json";
import { readEnv } from "../src/env";
import { createCalcServer, type CalcRecord } from "../src/server";

const key = "private-token";
const hash = createHash("sha256").update(key).digest("hex");
const { keys } = readEnv({ NIHO_FINANCE_CALC_KEYS: "example:" + hash });
const records: CalcRecord[] = [];
const part = {
  ...payrollPart,
  operations: payrollPart.operations.map((operation) =>
    operation.name !== "bonus"
      ? operation
      : {
          ...operation,
          input: payrollPart.operations[0]!.input,
          run() {
            throw new Error("private-defect");
          },
        },
  ),
};
const server = createCalcServer({
  parts: [part, attendancePart],
  keys,
  onAnswer: (record) => records.push(record),
});
beforeEach(() => {
  records.length = 0;
});
afterAll(() => server.close());

function createConnection() {
  const outgoing = new PassThrough();
  const incoming = new PassThrough();
  const client = Duplex.from({ readable: incoming, writable: outgoing });
  const peer = Duplex.from({ readable: outgoing, writable: incoming });
  client.on("close", () => peer.destroy());
  server.emit("connection", peer);
  return client;
}

const path = "/v1/payroll/monthly";
const auth = { Authorization: "bEaReR " + key };
const large = { "Content-Length": "1048577" };
function send(method: string, url: string, headers: Record<string, string> = auth, body?: string) {
  return new Promise<{ status: number | undefined; headers: IncomingHttpHeaders; text: string }>(
    (resolve, reject) => {
      const req = request({ createConnection, method, path: url, headers }, (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          text += chunk;
        });
        res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text }));
      });
      req.on("error", reject);
      if (body === undefined && headers["Content-Length"]) req.flushHeaders();
      else req.end(body);
    },
  );
}

it("checks the path, method, key and length before waiting for the body", async () => {
  for (const url of [
    path + "?private-query",
    "/v1/payroll/unknown",
    "/health?",
    "/v1/other",
    path + "/",
  ]) {
    const response = await send("PUT", url, large);
    expect(response.status).toBe(404);
    expect(response.text).toContain("NOT_FOUND");
    expect(records.at(-1)?.operation).toBeNull();
  }
  for (const [method, url, allow] of [
    ["HEAD", path, "GET, POST"],
    ["PUT", path, "GET, POST"],
    ["POST", "/health", "GET"],
    ["POST", "/v1/payroll", "GET"],
  ] as const) {
    const response = await send(method, url, large);
    expect(response.status).toBe(405);
    expect(response.headers).toMatchObject({ allow, connection: "close" });
    if (method !== "HEAD") expect(response.text).toContain("METHOD_NOT_ALLOWED");
  }
  for (const headers of [large, { ...large, Authorization: "Bearer bad-key" }]) {
    const response = await send("POST", path, headers);
    expect(response.status).toBe(401);
    expect(response.headers).toMatchObject({ "www-authenticate": "Bearer", connection: "close" });
    expect(response.text).toContain("UNAUTHORIZED");
    expect(records.at(-1)?.caller).toBeNull();
  }
  const response = await send("POST", path, { ...large, ...auth });
  expect(response.status).toBe(413);
  expect(response.text).toContain("TOO_LARGE");
  expect(JSON.stringify(records)).not.toMatch(/private-query|bad-key|private-token|\/v1/);
});

it("returns health, the list and the same schema as the CLI", async () => {
  const health = await send("GET", "/health", {});
  expect(health.text).toBe('{"ok":true}');
  expect(health.headers).toMatchObject({
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  const info = await send("GET", "/v1/payroll");
  expect(JSON.parse(info.text)).toEqual({
    part: "payroll",
    version: payrollPart.version,
    title: payrollPart.title,
    operations: payrollPart.operations.map(({ name, title }) => ({ name, title })),
    periods: payrollPart.periods,
  });
  expect(JSON.parse((await send("GET", path)).text)).toEqual(
    inputSchema(payrollPart.operations[0]!),
  );
});

it("stops at the byte limit for chunked input and accepts exactly 1 MB", async () => {
  const headers = { ...auth, "Transfer-Encoding": "chunked" };
  const input = JSON.stringify(monthly).padEnd(1048576);
  expect((await send("POST", path, headers, input)).status).toBe(200);
  const response = await send("POST", path, headers, input + "あ");
  expect(response.status).toBe(413);
  expect(response.headers.connection).toBe("close");
});

it("handles a disconnected client during a POST", async () => {
  const client = createConnection();
  const disconnected = new Promise<Error>((resolve) => client.once("error", resolve));
  client.write(
    "POST /v1/payroll/monthly HTTP/1.1\r\nHost: localhost\r\n" +
      "Authorization: Bearer " +
      key +
      "\r\nContent-Length: 50\r\n\r\n{",
  );
  await new Promise<void>((resolve) => setImmediate(resolve));
  client.destroy();
  expect(await disconnected).toMatchObject({ code: "ABORT_ERR" });
  await vi.waitFor(() => expect(records).toHaveLength(1));
  expect(records[0]?.status).toBe(400);
  expect((await send("GET", "/health", {})).status).toBe(200);
});

it("returns the operation output and logs only the allowed fields", async () => {
  const response = await send("POST", path, auth, JSON.stringify(monthly));
  expect(response.status).toBe(200);
  expect(JSON.parse(response.text)).toEqual(runOperation(payrollPart, "monthly", monthly));
  expect(records).toEqual([
    {
      severity: "INFO",
      event: "calc",
      caller: "example",
      operation: "payroll/monthly",
      method: "POST",
      status: 200,
      version: payrollPart.version,
      ms: expect.any(Number) as number,
      time: expect.any(String) as string,
    },
  ]);
});

it("runs the attendance month operation through the API", async () => {
  const input = {
    period: { start: "2026-06-01", end: "2026-06-01" },
    weekStart: 1,
    scheduledMinutes: 480,
    averageWorkMinutes: 9600,
    days: [{ date: "2026-06-01", type: "workday", leave: "paid_leave" }],
  };
  const response = await send("POST", "/v1/attendance/month", auth, JSON.stringify(input));
  expect(response.status).toBe(200);
  expect(JSON.parse(response.text)).toEqual(runOperation(attendancePart, "month", input));
  expect(JSON.parse(response.text)).toMatchObject({ result: { summary: { paidLeaveDays: "1" } } });
});

it("distinguishes bad input from a missing table and keeps details out of logs", async () => {
  for (const [body, status, code, detail] of [
    [
      JSON.stringify({ ...monthly, employeeName: "private-name" }),
      400,
      "INVALID_INPUT",
      "employeeName",
    ],
    ['{"taxablePay":1.0}', 400, "INVALID_INPUT", "INVALID_NUMBER"],
    ["{", 400, "INVALID_JSON", "INVALID_JSON"],
    [
      JSON.stringify({ ...monthly, paymentDate: "2019-07-25", premiumMonth: "2019-06" }),
      422,
      "UNSUPPORTED_PERIOD",
      "UNSUPPORTED_PERIOD",
    ],
  ] as const) {
    const response = await send("POST", path, auth, body);
    expect(response.status).toBe(status);
    expect(response.text).toContain(detail);
    expect(records.at(-1)?.code).toBe(code);
  }
  expect(JSON.stringify(records)).not.toMatch(
    /employeeName|private-|taxablePay|2019|\/v1|INVALID_NUMBER/,
  );
});

it("returns only the generic error and logs stack frames without the message", async () => {
  const response = await send("POST", "/v1/payroll/bonus", auth, JSON.stringify(monthly));
  expect(response.status).toBe(500);
  expect(JSON.parse(response.text)).toEqual({
    error: { code: "INTERNAL_ERROR", message: "部品の不具合です", errors: [] },
  });
  expect(records[0]?.frames?.[0]).toContain("    at ");
  expect(JSON.stringify(records)).not.toMatch(/private-|300000|部品の不具合/);
});
