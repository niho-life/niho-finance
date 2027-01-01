import { expect, it } from "vitest";
import { keepUntouched } from "@/lib/form-values";

it("変えていない欄は、表示のあとに別の人が保存した値を保つ", () => {
  const form = new FormData();
  form.set("name", "新しい商号");
  form.set("address", "東京都架空区 1");
  form.set("buildingName", "旧館");
  form.set(
    "shown",
    JSON.stringify({ name: "架空商会", address: "東京都架空区 1", buildingName: "旧館" }),
  );
  keepUntouched(form, { name: "架空商会", address: "大阪府架空市 2", buildingName: "新館" });
  expect(Object.fromEntries(form)).toEqual({
    name: "新しい商号",
    address: "大阪府架空市 2",
    buildingName: "新館",
  });
});
