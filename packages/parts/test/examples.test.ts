import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { PARTS } from "../scripts/catalog";
import { runOperation } from "../src/operation";

describe.each(PARTS.map(({ part }) => [part.name, part] as const))("%s", (name, part) => {
  const dir = new URL(`../parts/${name}/examples/`, import.meta.url);
  const read = (file: string) => JSON.parse(readFileSync(new URL(file, dir), "utf8")) as unknown;

  it.each(part.operations.map((row) => [row.name, row] as const))(
    "%s has an example and a schema",
    (operation, { input }) => {
      expect(runOperation(part, operation, read(`${operation}.json`))).toEqual(
        read(`${operation}.expected.json`),
      );
      expect(z.toJSONSchema(input, { io: "input", unrepresentable: "any" })).toMatchObject({
        type: "object",
      });
    },
  );

  it("has no example of an operation it lacks", () => {
    expect(readdirSync(dir).sort()).toEqual(
      part.operations.flatMap((row) => [`${row.name}.expected.json`, `${row.name}.json`]).sort(),
    );
  });
});
