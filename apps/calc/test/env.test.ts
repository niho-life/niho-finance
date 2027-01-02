import { expect, it } from "vitest";
import { readEnv } from "../src/env";

const a = "a".repeat(64);
const b = "b".repeat(64);
const c = "c".repeat(64);
const valid = { NIHO_FINANCE_CALC_KEYS: "app:" + a };
it("uses local defaults and permits two keys for one caller", () => {
  expect(readEnv(valid)).toEqual({
    keys: [{ name: "app", hash: Buffer.from(a, "hex") }],
    port: 8080,
    host: "127.0.0.1",
  });
  expect(
    readEnv({
      NIHO_FINANCE_CALC_KEYS: "app:" + a + ",app:" + b + ",other-1:" + c,
      PORT: "9000",
      NODE_ENV: "production",
    }),
  ).toEqual({
    keys: [
      { name: "app", hash: Buffer.from(a, "hex") },
      { name: "app", hash: Buffer.from(b, "hex") },
      { name: "other-1", hash: Buffer.from(c, "hex") },
    ],
    port: 9000,
    host: "0.0.0.0",
  });
});

it("rejects missing, duplicate and malformed keys without echoing values", () => {
  expect(() => readEnv({})).toThrow();
  for (const config of [
    "",
    "app:" + a + ",app:" + b + ",app:" + c,
    "app:" + a + ",other:" + a,
    "APP:" + a,
    "a".repeat(41) + ":" + a,
    "app:" + a.toUpperCase(),
    "app:" + a.slice(1),
    "app:" + a + ",",
    "private:value",
    "app:" + a + " ",
  ]) {
    const read = () => readEnv({ NIHO_FINANCE_CALC_KEYS: config });
    expect(read).toThrow(/NIHO_FINANCE_CALC_KEYS/);
    expect(read).not.toThrow(/private|value|aaa|bbb|ccc|APP|app/);
  }
  for (const PORT of ["", "65536", "-1", "private"]) {
    const read = () => readEnv({ ...valid, PORT });
    expect(read).toThrow(/PORT/);
    expect(read).not.toThrow(/private|65536|-1/);
  }
});
