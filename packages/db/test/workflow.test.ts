// Requires features: workflow
import { expect, it } from "vitest";
import { validateWorkflowForm } from "../src/workflow-forms";
import { WORKFLOW_TEMPLATES, workflowAmount } from "../src/workflow-rules";

const form = WORKFLOW_TEMPLATES[0]!.input;
const fields = Array.from({ length: 20 }, (_, i) => ({ ...form.fields[0]!, key: "field" + i }));
it("ひな形と20項目を保存できる", () => {
  for (const { input } of WORKFLOW_TEMPLATES) expect(validateWorkflowForm(input)).toEqual(input);
  expect(
    validateWorkflowForm({ ...form, fields: [...fields.slice(1), form.fields[1]] }).fields,
  ).toHaveLength(20);
  expect(() => validateWorkflowForm({ ...form, fields: [...fields, form.fields[1]] })).toThrow();
});
it("識別子の形と重複、金額の数、条件を確認する", () => {
  for (const key of ["a", "A1", "1a", "a_b", "a".repeat(17), form.fields[1]!.key])
    expect(() =>
      validateWorkflowForm({ ...form, fields: [{ ...fields[0], key }, form.fields[1]] }),
    ).toThrow();
  expect(() =>
    validateWorkflowForm({
      ...form,
      fields: [...form.fields, { ...form.fields[1], key: "other" }],
    }),
  ).toThrow();
  expect(() => validateWorkflowForm({ ...form, fields })).toThrow();
  expect(() => validateWorkflowForm({ ...form, steps: [form.steps[1]] })).toThrow();
  expect(workflowAmount("9,007,199,254,740,993")).toBe(9007199254740993n);
  for (const value of ["1.5", "1,2", "9223372036854775808"])
    expect(workflowAmount(value)).toBeNull();
});
it("候補は重複なく1〜20個", () => {
  const input = WORKFLOW_TEMPLATES[4]!.input;
  const options = fields.map((f) => f.key);
  const choice = (options: string[]) =>
    validateWorkflowForm({ ...input, fields: [{ ...input.fields[0], options }] });
  expect(choice(options).fields[0]?.options).toEqual(options);
  for (const invalid of [[], ["a", " a "], [" "], [...options, "extra"]])
    expect(() => choice(invalid)).toThrow();
});
