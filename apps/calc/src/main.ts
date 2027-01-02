import type { AddressInfo } from "node:net";
import { attendancePart } from "@niho-finance/parts/attendance";
import { payrollPart } from "@niho-finance/parts/payroll";
import { readEnv } from "./env";
import { createCalcServer } from "./server";

function log(record: object): void {
  process.stdout.write(JSON.stringify(record) + "\n");
}

const env = readEnv(process.env);
const server = createCalcServer({
  parts: [payrollPart, attendancePart],
  keys: env.keys,
  onAnswer: log,
});

server.listen(env.port, env.host, () => {
  const { port } = server.address() as AddressInfo;
  log({ severity: "INFO", event: "listening", port, time: new Date().toISOString() });
});

function stop(): void {
  setTimeout(() => process.exit(1), 9_000).unref();
  server.close(() => process.exit(0));
}
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
