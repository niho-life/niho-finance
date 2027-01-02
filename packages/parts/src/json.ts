import type { OperationOutput } from "./operation";

export function readInput(
  bytes: Uint8Array,
): { input: unknown } | Extract<OperationOutput, { error: unknown }> {
  let input: unknown;
  try {
    // The reviver visits children first. A unique marker keeps the path of each bad number
    // even when a valid integer rounds to the same value.
    const paths = new Map<unknown, string[]>();
    input = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes),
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
      return {
        error: {
          code: "INVALID_INPUT",
          message: "整数を確かめてください",
          errors: fields.map((field) => ({
            field,
            code: "INVALID_NUMBER",
            message: "数は範囲内の整数で指定してください",
          })),
        },
      };
    }
  } catch {
    return {
      error: { code: "INVALID_JSON", message: "入力は UTF-8 の JSON にしてください", errors: [] },
    };
  }
  return { input };
}
