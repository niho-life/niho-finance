import { z } from "zod";
import { runOperation, type Part } from "./operation";

const USAGE = (part: Part) => `${part.title} ${part.version}

使い方: node cli.js <操作> < 入力.json > 結果.json
        node cli.js schema <操作>   入力の JSON Schema
        node cli.js periods         対応している期間

操作:
${part.operations.map((row) => `  ${row.name.padEnd(20)}${row.title}`).join("\n")}
`;

/** JSON in, JSON out. Exit code: 0 a result, 1 a problem in the input, 2 a wrong call, 3 a defect. */
export async function runCli(part: Part): Promise<void> {
  try {
    await execute(part);
  } catch (error) {
    // The thrown message can contain input. Keep only V8 stack frames on stderr.
    const frames =
      error instanceof Error
        ? error.stack?.split("\n").filter((line) => /^ {4}at .*:\d+:\d+\)?$/.test(line))
        : [];
    process.stderr.write(["部品の不具合です", ...(frames ?? [])].join("\n") + "\n");
    process.exitCode = 3;
    process.stdout.write(
      JSON.stringify({
        error: { code: "INTERNAL_ERROR", message: "部品の不具合です", errors: [] },
      }) + "\n",
    );
  }
}

async function execute(part: Part): Promise<void> {
  const [command, target] = process.argv.slice(2);
  const print = (value: unknown) => process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
  if (command === undefined || command === "help" || command === "--help") {
    process.stdout.write(USAGE(part));
    return;
  }
  if (command === "periods") {
    print(part.periods);
    return;
  }
  const schema = command === "schema";
  const operation = part.operations.find((row) => row.name === (schema ? target : command));
  if (!operation) {
    process.stderr.write(USAGE(part));
    process.exitCode = 2;
    return;
  }
  if (schema) {
    print(z.toJSONSchema(operation.input, { io: "input", unrepresentable: "any" }));
    return;
  }
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  let input: unknown;
  try {
    // The reviver visits children first. A unique marker keeps the path of each bad number
    // even when a valid integer rounds to the same value.
    const paths = new Map<unknown, string[]>();
    input = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
      (_key: string, value: unknown, context?: { source?: string }) => {
        if (
          typeof value === "number" &&
          (!Number.isSafeInteger(value) || !/^-?(0|[1-9][0-9]*)$/.test(context?.source ?? ""))
        ) {
          const marker = {};
          paths.set(marker, [""]);
          return marker;
        }
        if (value && typeof value === "object") {
          const fields = Object.entries(value).flatMap(([key, child]) =>
            (paths.get(child) ?? []).map((path) => (path ? key + "." + path : key)),
          );
          if (fields.length) paths.set(value, fields);
        }
        return value;
      },
    );
    const fields = paths.get(input);
    if (fields) {
      print({
        error: {
          code: "INVALID_INPUT",
          message: "整数を確かめてください",
          errors: fields.map((field) => ({
            field,
            code: "INVALID_NUMBER",
            message: "数は範囲内の整数で指定してください",
          })),
        },
      });
      process.exitCode = 1;
      return;
    }
  } catch {
    print({
      error: { code: "INVALID_JSON", message: "入力は UTF-8 の JSON にしてください", errors: [] },
    });
    process.exitCode = 1;
    return;
  }
  const output = runOperation(part, operation.name, input);
  print(output);
  if ("error" in output) process.exitCode = 1;
}
