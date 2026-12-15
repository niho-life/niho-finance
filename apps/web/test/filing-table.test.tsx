// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { FilingTable } from "../app/(app)/closing/_filing/filing-table";
import { filingRows } from "../app/(app)/closing/_filing/row-inputs";

it("adds and removes separately named cells and keeps the selected journal line", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => {
      root.render(
        <form>
          <FilingTable
            name="overrides"
            label="仕訳行の事業区分"
            rows={[["42/1", 3]]}
            columns={[
              { label: "売上の仕訳行", choices: [{ value: "42/1", label: "架空の売上" }] },
              { label: "事業区分", choices: [{ value: 3, label: "第3種" }] },
            ]}
          />
        </form>,
      );
    });
    const form = host.querySelector("form");
    if (!form) throw new Error("missing form");
    const add = host.querySelector<HTMLButtonElement>('button[aria-label$="に明細を追加"]');
    await act(async () => add?.click());
    expect(host.querySelectorAll("select")).toHaveLength(4);
    const remove = host.querySelector<HTMLButtonElement>('button[aria-label$="2行目を削除"]');
    await act(async () => remove?.click());
    const values = Object.fromEntries(
      Array.from(new FormData(form), ([key, value]) => [key, String(value)]),
    );
    expect(filingRows(values, "overrides", ["仕訳行", "事業区分"])).toEqual([["42/1", "3"]]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("keeps punctuation in a field and names the incomplete cell", () => {
  const values = { "byItem.0.0": "試作 | 部品", "byItem.0.1": "4" };
  expect(filingRows(values, "byItem", ["品目名", "事業区分"])).toEqual([["試作 | 部品", "4"]]);
  expect(() => filingRows({ "byItem.0.0": "試作" }, "byItem", ["品目名", "事業区分"])).toThrow(
    "1行目の「事業区分」",
  );
});
