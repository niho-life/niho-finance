import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { buildSync } from "esbuild";
import { afterAll, describe, expect, it } from "vitest";

const cli = buildSync({
  stdin: {
    contents: `
import {runCli} from "./src/cli";
import {ledgerPart} from "./src/ledger/part";
await runCli({...ledgerPart,operations:[...ledgerPart.operations,{
 name:"broken",input:ledgerPart.operations[1].input,
 run(input){throw new RangeError("broken: "+input.amount)}
}]});
`,
    resolveDir: new URL("..", import.meta.url).pathname,
  },
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  write: false,
}).outputFiles[0]!.text;
const dir = mkdtempSync(join(tmpdir(), "parts-cli-"));
const file = join(dir, "cli.mjs");
writeFileSync(file, cli);
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const call = (command: string, number: string) =>
  spawnSync(process.execPath, [file, command], {
    encoding: "utf8",
    input: `{"amount":${number},"date":"2026-04-01","includesTax":true,"taxCategoryCode":"sales_10"}`,
  });

describe("実行形式の終了コード", () => {
  it.each(["1.0", "1e3", "1.00000000000000001", "9007199254740992", "-9007199254740992"])(
    "rejects %s as written",
    (number) => {
      const result = call("consumption-tax", number);
      expect(result.status).toBe(1);
      expect(JSON.parse(result.stdout)).toMatchObject({
        error: { code: "INVALID_INPUT", errors: [{ field: "amount" }] },
      });
    },
  );
  it.each(["-9007199254740991", "9007199254740991", "-0"])("accepts %s", (number) =>
    expect(call("consumption-tax", number).status).toBe(0),
  );
  it("keeps the path of a nested number", () => {
    const result = spawnSync(process.execPath, [file, "invoice-totals"], {
      encoding: "utf8",
      input: '{"lines":[{"quantity":"1.0"},{"quantity":1e3}]}',
    });
    expect(result.status).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      error: { errors: [{ field: "lines.1.quantity" }] },
    });
  });
  it("returns 2 for an unknown operation", () => expect(call("missing", "1").status).toBe(2));
  it("returns 3 without leaking the input or the defect", () => {
    const result = call("broken", "987654321");
    expect(result.status).toBe(3);
    expect(JSON.parse(result.stdout)).toMatchObject({ error: { code: "INTERNAL_ERROR" } });
    expect(result.stdout + result.stderr).not.toMatch(/987654321|broken:/);
    expect(result.stderr).toContain("    at ");
    expect(result.stdout).not.toContain("    at ");
  });
});
