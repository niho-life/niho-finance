import { describe, expect, it } from "vitest";
import { z } from "zod";
import { date, defineOperation, runOperation, yen, type Part } from "../src/operation";

const part: Part = {
  name: "sample",
  title: "見本",
  version: "1.2.3",
  periods: [],
  operations: [
    defineOperation({
      name: "double",
      title: "2 倍",
      input: z.strictObject({ amount: yen, on: date.optional() }),
      run: ({ amount }) => ({ result: { amount: amount * 2n, skipped: undefined } }),
    }),
    defineOperation({
      name: "broken",
      title: "不具合",
      input: z.strictObject({}),
      run: () => {
        throw new TypeError("a defect");
      },
    }),
  ],
};
const max = Number.MAX_SAFE_INTEGER;

describe("the JSON form of a part", () => {
  it("returns amounts as the integers they came in as, with the version", () => {
    expect(runOperation(part, "double", { amount: -3 })).toEqual({
      part: "sample",
      version: "1.2.3",
      operation: "double",
      result: { amount: -6 },
      basis: [],
    });
  });

  it.each([1.5, max + 1, "100", null])("does not take %s as an amount", (amount) => {
    expect(runOperation(part, "double", { amount })).toMatchObject({
      error: { code: "INVALID_INPUT", errors: [{ field: "amount" }] },
    });
  });

  it("names an unknown key, a date that does not exist, and an unknown operation", () => {
    expect(runOperation(part, "double", { amount: 1, note: "" })).toMatchObject({
      error: { errors: [{ code: "UNRECOGNIZED_KEYS" }] },
    });
    expect(runOperation(part, "double", { amount: 1, on: "2027-02-29" })).toMatchObject({
      error: { errors: [{ field: "on" }] },
    });
    expect(runOperation(part, "triple", {})).toMatchObject({
      error: { code: "UNKNOWN_OPERATION" },
    });
  });

  it("refuses a result it cannot write exactly", () => {
    expect(runOperation(part, "double", { amount: max })).toMatchObject({
      error: { code: "INVALID_INPUT" },
    });
  });

  it("does not report a defect of the part as a problem of the input", () => {
    expect(() => runOperation(part, "broken", {})).toThrow(TypeError);
  });
});

describe("不具合の判定", () => {
  it("does not turn a range defect into an input error", () => {
    const broken = {
      ...part,
      operations: [
        {
          ...part.operations[0]!,
          run: () => {
            throw new RangeError("broken");
          },
        },
      ],
    };
    expect(() => runOperation(broken, "double", { amount: 1 })).toThrow(RangeError);
  });
});
