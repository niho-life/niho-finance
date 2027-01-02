import { expect, it } from "vitest";
import { parseServerReport, type ServerReport } from "../src/server-report";

const report: ServerReport = {
  tool: "niho-install-check",
  schema: 1,
  os: "Linux",
  arch: "x86_64",
  docker: "ok",
  composeMajor: 2,
  memoryMiB: 3911,
  freeDiskMiB: 51200,
  clock: "synced",
  updates: "active",
  registry: "reachable",
  url: "not_checked",
  issuer: "not_checked",
};
const json = JSON.stringify(report);
it("前後の空白を除いて結果を読む", () => {
  expect(parseServerReport(" \n" + json + "\t ")).toEqual({ ok: true, report });
  expect(
    parseServerReport(
      JSON.stringify({ ...report, composeMajor: null, memoryMiB: null, freeDiskMiB: null }),
    ).ok,
  ).toBe(true);
});
it("UTF-8 の 8 KiB を境に検査する", () => {
  const padded = json.replace("Linux", "Linux" + "a".repeat(8192 - json.length));
  expect(parseServerReport(" " + padded + " ").ok).toBe(true);
  expect(parseServerReport(padded.replace("Linux", "あいう")).ok).toBe(false);
});
it("欠けたキーをすべて断る", () => {
  for (const key of Object.keys(report)) {
    if (key === "updates") continue;
    const missing: Record<string, unknown> = { ...report };
    delete missing[key];
    expect(parseServerReport(JSON.stringify(missing)).ok).toBe(false);
  }
});
it("以前の診断では自動更新を要確認にする", () => {
  const { updates: _updates, ...previous } = report;
  expect(parseServerReport(JSON.stringify(previous))).toEqual({
    ok: true,
    report: { ...previous, updates: "unknown" },
  });
});
it("別の道具、知らないキー、型と値の外れを断る", () => {
  const invalid = [
    { tool: "other" },
    { schema: 2 },
    { schema: "1" },
    { extra: 1 },
    { ["__proto__"]: null },
    { arch: "" },
    { os: "Linux\n" },
    { arch: "a/b" },
    { docker: "yes" },
    { composeMajor: "2" },
    { memoryMiB: -1 },
    { freeDiskMiB: 1.5 },
    { freeDiskMiB: 2 ** 53 },
    { clock: false },
    { registry: "ok" },
    { url: "https://example.org" },
    { issuer: [] },
  ];
  for (const change of invalid)
    expect(parseServerReport(JSON.stringify({ ...report, ...change }))).toEqual({ ok: false });
  for (const input of ["", "null", "[]", "true", "{", "not JSON"])
    expect(parseServerReport(input)).toEqual({ ok: false });
});
