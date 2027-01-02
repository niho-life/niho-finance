import { readInput } from "./json";
import { internalError, stackFrames, inputSchema, runOperation, type Part } from "./operation";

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
    const frames = stackFrames(error);
    process.stderr.write(["部品の不具合です", ...(frames ?? [])].join("\n") + "\n");
    process.exitCode = 3;
    process.stdout.write(JSON.stringify(internalError) + "\n");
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
    print(inputSchema(operation));
    return;
  }
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  const parsed = readInput(Buffer.concat(chunks));
  const output = "error" in parsed ? parsed : runOperation(part, operation.name, parsed.input);
  print(output);
  if ("error" in output) process.exitCode = 1;
}
